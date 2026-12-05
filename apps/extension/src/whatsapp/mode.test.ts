import { describe, expect, it } from 'vite-plus/test';
import { WHATSAPP_PHOTO_MIME_TYPES, WHATSAPP_VIDEO_MIME_TYPES } from './limits.ts';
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
