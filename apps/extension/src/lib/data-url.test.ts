import { afterEach, beforeEach, describe, it, expect } from 'vite-plus/test';
import { blobToDataUrl, jsonToDataUrl } from './data-url';

describe('blobToDataUrl', () => {
  it('converts a small text blob to a base64 data URL', async () => {
    const blob = new Blob(['hello'], { type: 'text/plain' });
    const result = await blobToDataUrl(blob);
    expect(result).toBe('data:text/plain;base64,aGVsbG8=');
  });

  it('falls back to application/octet-stream for blobs with no MIME type', async () => {
    const blob = new Blob(['raw']);
    const result = await blobToDataUrl(blob);
    expect(result).toMatch(/^data:application\/octet-stream;base64,/);
  });

  it('round-trips binary data correctly', async () => {
    const bytes = new Uint8Array([0, 1, 127, 128, 255]);
    const blob = new Blob([bytes], { type: 'application/octet-stream' });
    const dataUrl = await blobToDataUrl(blob);
    const base64 = dataUrl.split(',')[1] ?? '';
    const decoded = atob(base64);
    const result = new Uint8Array(decoded.length);
    for (let i = 0; i < decoded.length; i++) result[i] = decoded.charCodeAt(i);
    expect(result).toEqual(bytes);
  });
});

describe('jsonToDataUrl', () => {
  it('round-trips a JSON value with unicode as a base64 JSON data URL', () => {
    const value = { a: 1, b: 'café ☕', c: [true, null] };
    const url = jsonToDataUrl(value);
    expect(url).toMatch(/^data:application\/json;base64,/);
    const bytes = Uint8Array.from(atob(url.split(',')[1] ?? ''), c => c.charCodeAt(0));
    expect(JSON.parse(new TextDecoder().decode(bytes))).toEqual(value);
  });
});

const platformEncoders = {
  native: function toBase64(this: Uint8Array) {
    return Buffer.from(this).toString('base64');
  },
  fallback: undefined,
};

describe.each(Object.entries(platformEncoders))('data URLs with the %s encoder', (_, encoder) => {
  const platform = Object.getOwnPropertyDescriptor(Uint8Array.prototype, 'toBase64');

  beforeEach(() => {
    if (encoder)
      Object.defineProperty(Uint8Array.prototype, 'toBase64', {
        configurable: true,
        value: encoder,
      });
    else Reflect.deleteProperty(Uint8Array.prototype, 'toBase64');
  });

  afterEach(() => {
    if (platform) Object.defineProperty(Uint8Array.prototype, 'toBase64', platform);
    else Reflect.deleteProperty(Uint8Array.prototype, 'toBase64');
  });

  it('encodes blobs larger than one encoding block', async () => {
    const bytes = Uint8Array.from({ length: 20_000 }, (_, index) => index % 256);
    const url = await blobToDataUrl(new Blob([bytes], { type: 'application/octet-stream' }));
    expect(url).toBe(
      `data:application/octet-stream;base64,${Buffer.from(bytes).toString('base64')}`
    );
  });

  it('encodes unicode JSON as UTF-8', () => {
    const value = { name: 'café ☕ 📷', nested: ['ñ', '中文'] };
    expect(jsonToDataUrl(value)).toBe(
      `data:application/json;base64,${Buffer.from(JSON.stringify(value, null, 2)).toString('base64')}`
    );
  });
});
