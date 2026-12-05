import { Either, FastCheck as fc, Schema } from 'effect';
import { describe, expect, it } from 'vite-plus/test';
import { createOperationId, createRequestId } from '../download/contracts.ts';
import {
  CaptureChunk,
  CaptureStart,
  decodeWhatsAppDescriptor,
  decodeWhatsAppInbound,
  decodeWhatsAppOutbound,
  encodeWhatsAppInbound,
  createWhatsAppCaptureId,
  type WhatsAppCaptureDescriptor,
} from './contracts.ts';
import {
  canonicalBase64ChunkLength,
  decodeCanonicalBase64,
  encodeBase64 as encodeChunk,
} from './base64.ts';
import {
  WHATSAPP_MAX_CHUNK_BYTES,
  WHATSAPP_MAX_CHUNKS,
  WHATSAPP_MAX_MEDIA_BYTES,
  WHATSAPP_MAX_VIDEO_DURATION_MS,
  WHATSAPP_MAX_DIMENSION,
  WHATSAPP_MIN_DIMENSION,
  WHATSAPP_PROTOCOL_VERSION,
  WHATSAPP_RETENTION_MS,
  WHATSAPP_TRANSFER_TIMEOUT_MS,
  WHATSAPP_IDLE_TIMEOUT_MS,
} from './limits.ts';

const encodeBase64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64');

function withLenientPlatformBase64(run: () => void): void {
  Object.defineProperty(Uint8Array, 'fromBase64', {
    configurable: true,
    value: (value: string) => new Uint8Array(Buffer.from(value, 'base64')),
  });
  Object.defineProperty(Uint8Array.prototype, 'toBase64', {
    configurable: true,
    value(this: Uint8Array) {
      return encodeBase64(this);
    },
  });
  try {
    run();
  } finally {
    Reflect.deleteProperty(Uint8Array, 'fromBase64');
    Reflect.deleteProperty(Uint8Array.prototype, 'toBase64');
  }
}

describe('WhatsApp capture contracts', () => {
  const operationId = createOperationId();
  const requestId = createRequestId();

  it('decodes the fixed CaptureStart contract and rejects excess properties', () => {
    const start = CaptureStart.make({
      protocolVersion: WHATSAPP_PROTOCOL_VERSION,
      requestId,
      operationId,
      tag: 'CaptureStart',
      maxMediaBytes: WHATSAPP_MAX_MEDIA_BYTES,
      maxChunkBytes: WHATSAPP_MAX_CHUNK_BYTES,
      maxChunks: WHATSAPP_MAX_CHUNKS,
      maxUnacknowledgedChunks: 1,
      idleTimeoutMs: WHATSAPP_IDLE_TIMEOUT_MS,
      transferTimeoutMs: WHATSAPP_TRANSFER_TIMEOUT_MS,
      retentionMs: WHATSAPP_RETENTION_MS,
    });
    const decoded = decodeWhatsAppInbound(encodeWhatsAppInbound(start));
    expect(Either.isRight(decoded)).toBe(true);
    expect(
      Either.isRight(decodeWhatsAppInbound(Object.assign({}, start, { secret: 'nope' })))
    ).toBe(false);
  });

  it('rejects unknown tags and excess fields on every public decode boundary', () => {
    const photoDescriptor = {
      captureId: createWhatsAppCaptureId(),
      kind: 'photo',
      mimeType: 'image/jpeg',
      byteLength: 1,
      width: WHATSAPP_MIN_DIMENSION,
      height: WHATSAPP_MIN_DIMENSION,
      capturedAt: 1,
    };
    expect(
      Either.isLeft(
        decodeWhatsAppInbound({
          protocolVersion: 1,
          requestId,
          operationId,
          tag: 'Unknown',
        })
      )
    ).toBe(true);
    expect(
      Either.isLeft(
        decodeWhatsAppOutbound({
          protocolVersion: 1,
          requestId,
          operationId,
          tag: 'CaptureFailure',
          reason: 'not-visible',
          secret: 'must-not-cross-boundary',
        })
      )
    ).toBe(true);
    expect(Either.isLeft(decodeWhatsAppDescriptor({ ...photoDescriptor, durationMs: 1 }))).toBe(
      true
    );
    expect(
      Either.isLeft(decodeWhatsAppDescriptor({ ...photoDescriptor, secret: 'must-not-retain' }))
    ).toBe(true);
  });

  it('requires exact kind and MIME agreement in metadata and descriptors', () => {
    const metadata = {
      protocolVersion: 1,
      requestId,
      operationId,
      tag: 'CaptureMetadata',
      kind: 'photo',
      mimeType: 'video/mp4',
      byteLength: 1,
      width: WHATSAPP_MIN_DIMENSION,
      height: WHATSAPP_MIN_DIMENSION,
    };
    expect(Either.isRight(decodeWhatsAppOutbound(metadata))).toBe(false);
    const photo: WhatsAppCaptureDescriptor = {
      captureId: createWhatsAppCaptureId(),
      kind: 'photo',
      mimeType: 'image/jpeg',
      byteLength: 1,
      width: WHATSAPP_MIN_DIMENSION,
      height: WHATSAPP_MAX_DIMENSION,
      capturedAt: 1,
    };
    expect(Either.isRight(decodeWhatsAppDescriptor(photo))).toBe(true);
    expect(
      Either.isRight(
        decodeWhatsAppDescriptor(
          Object.assign({}, photo, { durationMs: WHATSAPP_MAX_VIDEO_DURATION_MS })
        )
      )
    ).toBe(false);
  });

  it('accepts only canonical standard base64 and bounded decoded lengths', () => {
    const bytes = new Uint8Array([0, 1, 2, 253, 254]);
    const encoded = encodeBase64(bytes);
    expect(decodeCanonicalBase64(encoded)).toEqual(bytes);
    expect(decodeCanonicalBase64(encoded.replace(/=+$/u, ''))).toBeUndefined();
    expect(decodeCanonicalBase64('-w==')).toBeUndefined();
    expect(decodeCanonicalBase64(`${encoded} `)).toBeUndefined();
    expect(decodeCanonicalBase64('AQ==')).toEqual(new Uint8Array([1]));
    expect(decodeCanonicalBase64('AR==')).toBeUndefined();
    expect(decodeCanonicalBase64('AAE=')).toEqual(new Uint8Array([0, 1]));
    expect(decodeCanonicalBase64('AAF=')).toBeUndefined();
    expect(
      decodeCanonicalBase64(encodeBase64(new Uint8Array(WHATSAPP_MAX_CHUNK_BYTES + 1)))
    ).toBeUndefined();
    const fullChunk = encodeBase64(new Uint8Array(WHATSAPP_MAX_CHUNK_BYTES));
    expect(decodeCanonicalBase64(fullChunk)?.length).toBe(WHATSAPP_MAX_CHUNK_BYTES);
  });

  it('decodes every chunk it encodes back to the same bytes and length', () => {
    fc.assert(
      fc.property(fc.uint8Array({ minLength: 1, maxLength: 1024 }), bytes => {
        const payload = encodeBase64(bytes);
        expect(canonicalBase64ChunkLength(payload)).toBe(bytes.length);
        expect(decodeCanonicalBase64(payload)).toEqual(bytes);
      })
    );
  });

  it('accepts a payload only in the one base64 spelling of its bytes', () => {
    const symbol = fc.constantFrom(
      ...'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/=-_ '.split('')
    );
    const respelled = fc
      .tuple(fc.uint8Array({ minLength: 1, maxLength: 64 }), fc.nat(), symbol)
      .map(([bytes, at, replacement]) => {
        const payload = encodeBase64(bytes);
        const index = at % payload.length;
        return `${payload.slice(0, index)}${replacement}${payload.slice(index + 1)}`;
      });
    fc.assert(
      fc.property(respelled, payload => {
        const bytes = decodeCanonicalBase64(payload);
        if (bytes) expect(encodeBase64(bytes)).toBe(payload);
      })
    );
  });

  it('hands a platform base64 decoder only the canonical spelling of each chunk', () => {
    const payloads = fc.oneof(
      fc.uint8Array({ minLength: 1, maxLength: 64 }).map(encodeBase64),
      fc.string({ maxLength: 64 })
    );
    fc.assert(
      fc.property(fc.uint8Array({ minLength: 1, maxLength: 64 }), payloads, (bytes, payload) => {
        const fallback = decodeCanonicalBase64(payload);
        withLenientPlatformBase64(() => {
          expect(encodeChunk(bytes)).toBe(encodeBase64(bytes));
          expect(decodeCanonicalBase64(payload)).toEqual(fallback);
        });
      })
    );
  });

  it('rejects zero-length and malformed chunk envelopes before bytes are retained', () => {
    const base = {
      protocolVersion: 1,
      requestId,
      operationId,
      tag: 'CaptureChunk' as const,
      sequence: 0,
    };
    expect(
      Either.isRight(decodeWhatsAppOutbound({ ...base, decodedLength: 0, payload: 'AAAA' }))
    ).toBe(false);
    expect(
      Either.isRight(decodeWhatsAppOutbound({ ...base, decodedLength: 1, payload: '!!!!' }))
    ).toBe(false);
    expect(
      Either.isRight(decodeWhatsAppOutbound({ ...base, decodedLength: 1, payload: 'AB==' }))
    ).toBe(false);
    expect(Either.isRight(decodeWhatsAppOutbound({ ...base, decodedLength: 1, payload: '' }))).toBe(
      false
    );
    expect(
      Schema.decodeUnknownSync(CaptureChunk)({
        ...base,
        decodedLength: 1,
        payload: 'AA==',
      })
    ).toMatchObject({ sequence: 0 });
  });
});
