import { FastCheck as fc } from 'effect';
import { describe, expect, it } from 'vite-plus/test';
import { CheckIncompleteReason } from '@gramgrab/protocol';
import {
  GraphQLRequestFailed,
  HttpError,
  InvalidInstagramUrl,
  LinkedLoginUnavailable,
  MediaDashOnlyUnsupported,
  MediaNotFound,
  NetworkError,
  RateLimited,
  ResponseShapeUnknown,
  AnswerUntrusted,
  UsernameUnresolved,
} from '../effect/errors.ts';
import { thrownValue } from '../test/thrown-value.ts';
import { isOperationFailure } from './contracts.ts';
import {
  historyFailure,
  normalizeBrowserDownloadFailure,
  normalizeFrameFailure,
  normalizeMediaTransferFailure,
  normalizeSourceFailure,
} from './normalize.ts';

describe('operation failure normalization', () => {
  it('normalizes an invalid source URL as a batch input rejection', () => {
    expect(
      normalizeSourceFailure(new InvalidInstagramUrl({ url: 'https://example.com' }))
    ).toMatchObject({
      code: 'INPUT_INVALID_SOURCE_URL',
      phase: 'input',
      scope: 'batch',
    });
  });

  it.each([
    [new GraphQLRequestFailed({ status: 401 }), 'IG_NOT_AUTHENTICATED'],
    [new GraphQLRequestFailed({ status: 403 }), 'IG_ACCESS_FORBIDDEN'],
    [new GraphQLRequestFailed({ status: 503 }), 'SOURCE_SERVER_FAILED'],
    [new ResponseShapeUnknown({ context: 'shortcode' }), 'IG_RESPONSE_SHAPE_UNKNOWN'],
    [new AnswerUntrusted({ reason: 'not-json' }), 'SOURCE_SERVER_FAILED'],
  ])('normalizes typed source causes', (cause, code) => {
    const failure = normalizeSourceFailure(cause);

    expect(failure.code).toBe(code);
    expect(failure.scope).toBe('batch');
  });

  it.each([
    [new HttpError({ status: 403, message: 'Forbidden' }), 'MEDIA_URL_EXPIRED'],
    [new HttpError({ status: 404, message: 'Not Found' }), 'MEDIA_NOT_FOUND'],
    [new HttpError({ status: 500, message: 'Server Error' }), 'MEDIA_NETWORK_FAILED'],
    [new NetworkError({ cause: 'offline' }), 'MEDIA_NETWORK_FAILED'],
    ['something else entirely', 'MEDIA_UNEXPECTED_FAILURE'],
  ])('classifies a media transfer by its transport outcome', (cause, code) => {
    const failure = normalizeMediaTransferFailure(cause);

    expect(failure.code).toBe(code);
    expect(failure.phase).toBe('media-transfer');
    expect(failure.scope).toBe('item');
  });

  it('keeps history store failures free of any diagnostic cause', () => {
    for (const code of [
      'HISTORY_VERSION_UNSUPPORTED',
      'HISTORY_ENTRY_NOT_FOUND',
      'HISTORY_ITEM_UNRESOLVED',
      'HISTORY_STORE_FAILED',
    ] as const) {
      const failure = historyFailure(code);

      expect(failure).toEqual({
        platform: 'instagram',
        code,
        phase: 'history',
        scope: expect.any(String),
      });
    }
  });

  it('isolates string matching to the string-only browser adapter', () => {
    expect(normalizeBrowserDownloadFailure(new Error('Permission denied')).code).toBe(
      'BROWSER_DOWNLOAD_BLOCKED'
    );
    expect(normalizeBrowserDownloadFailure(new Error('disk full')).code).toBe(
      'BROWSER_DOWNLOAD_FILE_FAILED'
    );
  });
});

const status = fc.integer({ min: 100, max: 599 });
const failureCause = fc.oneof(
  thrownValue,
  thrownValue.map(cause => new NetworkError({ cause })),
  fc.string().map(url => new InvalidInstagramUrl({ url })),
  fc.string().map(username => new UsernameUnresolved({ username })),
  fc.string().map(hint => new MediaNotFound({ hint })),
  fc.string().map(context => new ResponseShapeUnknown({ context })),
  fc.string().map(mediaId => new MediaDashOnlyUnsupported({ mediaId })),
  fc.record({ status, message: fc.string() }).map(fields => new HttpError(fields)),
  status.map(code => new GraphQLRequestFailed({ status: code })),
  fc.constant(new RateLimited({ status: 429 })),
  fc
    .constantFrom('missing' as const, 'ended' as const)
    .map(reason => new LinkedLoginUnavailable({ reason })),
  fc.constantFrom(...CheckIncompleteReason.literals).map(reason => new AnswerUntrusted({ reason }))
);

describe('operation failure normalization properties', () => {
  it('turns any failure into an operation failure the registry accepts', () => {
    fc.assert(
      fc.property(failureCause, cause => {
        const normalized = [
          normalizeSourceFailure(cause),
          normalizeMediaTransferFailure(cause),
          normalizeBrowserDownloadFailure(cause),
          normalizeFrameFailure('timeout', cause),
        ];
        expect(normalized.filter(failure => !isOperationFailure(failure))).toEqual([]);
      })
    );
  });

  it('keeps every cause out of a WhatsApp download failure', () => {
    fc.assert(
      fc.property(failureCause, cause => {
        const normalized = normalizeBrowserDownloadFailure(cause, 'whatsapp');
        expect(isOperationFailure(normalized)).toBe(true);
        expect(normalized).not.toHaveProperty('cause');
      })
    );
  });

  it('blames the format only for an unreadable answer and a rate limit only for a 429', () => {
    fc.assert(
      fc.property(failureCause, cause => {
        const { code } = normalizeSourceFailure(cause);
        expect(code === 'IG_RESPONSE_SHAPE_UNKNOWN').toBe(cause instanceof ResponseShapeUnknown);
        expect(code === 'IG_RATE_LIMITED').toBe(cause instanceof RateLimited);
      })
    );
  });
});
