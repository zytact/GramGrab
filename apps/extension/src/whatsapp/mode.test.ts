import { Either, FastCheck as fc } from 'effect';
import { describe, expect, it } from 'vite-plus/test';
import { decodeWhatsAppHistoryReceipt } from '../history/contracts.ts';
import { clampFrameSecond } from '../frame-export/timestamp.ts';
import {
  WHATSAPP_MAX_VIDEO_DURATION_MS,
  WHATSAPP_PHOTO_MIME_TYPES,
  WHATSAPP_VIDEO_MIME_TYPES,
} from './limits.ts';
import { NAME_FREE_FILENAME, nameFreeFilename } from './filename.ts';
import {
  DIRECT_EXPORT,
  SILENT_EXPORT,
  silentFilename,
  whatsappExportSelection,
  type WhatsAppExportChoice,
} from './mode.ts';

describe('WhatsApp export mode', () => {
  it('derives mode and filename from the one chosen export', () => {
    expect(
      whatsappExportSelection({ kind: 'video', edited: false }, DIRECT_EXPORT, 'visible-status.mp4')
    ).toEqual({ mode: 'direct', filename: 'visible-status.mp4' });
    expect(
      whatsappExportSelection(
        { kind: 'video', edited: false },
        { mode: 'frame', timestampSeconds: 9 },
        'visible-status.mp4'
      )
    ).toEqual({
      mode: 'frame',
      filename: 'visible-status_frame_00-09.jpg',
      frameTimestampSeconds: 9,
    });
    expect(
      whatsappExportSelection({ kind: 'video', edited: false }, SILENT_EXPORT, 'visible-status.mp4')
    ).toEqual({ mode: 'silent', filename: 'visible-status-muted.mp4' });
  });

  it('names an edited photo .jpg, since its edits re-encode it as JPEG', () => {
    expect(
      whatsappExportSelection({ kind: 'photo', edited: true }, DIRECT_EXPORT, 'visible-status.webp')
    ).toEqual({ mode: 'direct', filename: 'visible-status.jpg' });
  });

  it('keeps photos direct-only', () => {
    expect(
      whatsappExportSelection(
        { kind: 'photo', edited: false },
        { mode: 'frame', timestampSeconds: 3 },
        'visible-status.jpg'
      )
    ).toEqual({ mode: 'direct', filename: 'visible-status.jpg' });
  });

  it('adds the muted suffix without exposing a source name', () => {
    expect(silentFilename('whatsapp-visible-status-20260811T000000Z.mp4')).toBe(
      'whatsapp-visible-status-20260811T000000Z-muted.mp4'
    );
  });

  it('saves every export of every capture under a name-free filename', () => {
    const capturedAt = Date.UTC(2026, 7, 11, 9, 30, 15, 250);
    const photos = WHATSAPP_PHOTO_MIME_TYPES.flatMap(mimeType =>
      [false, true].map(edited =>
        whatsappExportSelection(
          { kind: 'photo', edited },
          DIRECT_EXPORT,
          nameFreeFilename(capturedAt, mimeType)
        )
      )
    );
    const videos = WHATSAPP_VIDEO_MIME_TYPES.flatMap(mimeType =>
      (
        [
          DIRECT_EXPORT,
          SILENT_EXPORT,
          { mode: 'frame', timestampSeconds: 0 },
          { mode: 'frame', timestampSeconds: 599 },
        ] satisfies WhatsAppExportChoice[]
      ).map(choice =>
        whatsappExportSelection(
          { kind: 'video', edited: false },
          choice,
          nameFreeFilename(capturedAt, mimeType)
        )
      )
    );

    for (const { filename } of [...photos, ...videos]) expect(filename).toMatch(NAME_FREE_FILENAME);
  });
});

const capturedAt = fc.integer({ min: 0, max: Date.UTC(9999, 11, 31, 23, 59, 59, 999) });
const videoSeconds = fc.double({
  min: 0.001,
  max: WHATSAPP_MAX_VIDEO_DURATION_MS / 1000,
  noNaN: true,
});
const videoChoice: fc.Arbitrary<WhatsAppExportChoice> = fc.oneof(
  fc.constant(DIRECT_EXPORT),
  fc.constant(SILENT_EXPORT),
  fc
    .tuple(fc.double({ min: -60, max: 700, noNaN: true }), videoSeconds)
    .map(([requested, duration]) => ({
      mode: 'frame' as const,
      timestampSeconds: clampFrameSecond(requested, duration),
    }))
);
const capture = fc.oneof(
  fc.record({
    kind: fc.constant('photo' as const),
    mimeType: fc.constantFrom(...WHATSAPP_PHOTO_MIME_TYPES),
    edited: fc.boolean(),
    choice: videoChoice,
  }),
  fc.record({
    kind: fc.constant('video' as const),
    mimeType: fc.constantFrom(...WHATSAPP_VIDEO_MIME_TYPES),
    edited: fc.boolean(),
    choice: videoChoice,
  })
);

describe('WhatsApp export selection properties', () => {
  it('saves every export under a name-free filename its history receipt accepts', () => {
    fc.assert(
      fc.property(capture, capturedAt, ({ kind, mimeType, edited, choice }, at) => {
        const { filename } = whatsappExportSelection(
          { kind, edited },
          choice,
          nameFreeFilename(at, mimeType)
        );
        const receipt = decodeWhatsAppHistoryReceipt({
          source: 'whatsapp',
          mediaKind: kind,
          timestamp: at,
          savedFilename: filename,
          outcome: 'accepted',
        });
        expect(filename).toMatch(NAME_FREE_FILENAME);
        expect(Either.isRight(receipt)).toBe(true);
      })
    );
  });

  it('exports a photo directly, as JPEG once edited, and a video by exactly the chosen mode', () => {
    fc.assert(
      fc.property(capture, capturedAt, ({ kind, mimeType, edited, choice }, at) => {
        const selection = whatsappExportSelection(
          { kind, edited },
          choice,
          nameFreeFilename(at, mimeType)
        );
        if (kind === 'video') expect(selection.mode).toBe(choice.mode);
        else expect(selection.mode).toBe('direct');
        if (kind === 'photo' && edited) expect(selection.filename).toMatch(/\.jpg$/u);
        if (selection.mode === 'frame' && choice.mode === 'frame')
          expect(selection.frameTimestampSeconds).toBe(choice.timestampSeconds);
      })
    );
  });
});
