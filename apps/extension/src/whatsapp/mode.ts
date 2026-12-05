import { frameFilename } from '../frame-export/timestamp.ts';
import { extensionForWhatsAppMime, type WhatsAppMimeType } from './limits.ts';

export type WhatsAppExportItem = {
  readonly kind: 'photo' | 'video';
  readonly edited: boolean;
};

/**
 * The one export a person has chosen for a held capture. A frame and a silent re-encode are
 * alternatives, so a capture that is both cannot be written down.
 */
export type WhatsAppExportChoice =
  | { readonly mode: 'direct' }
  | { readonly mode: 'frame'; readonly timestampSeconds: number }
  | { readonly mode: 'silent' };

export type WhatsAppExportSelection =
  | { readonly mode: 'direct'; readonly filename: string }
  | { readonly mode: 'frame'; readonly filename: string; readonly frameTimestampSeconds: number }
  | { readonly mode: 'silent'; readonly filename: string };

export const DIRECT_EXPORT: WhatsAppExportChoice = { mode: 'direct' };
export const SILENT_EXPORT: WhatsAppExportChoice = { mode: 'silent' };

/**
 * Every filename a WhatsApp export can save: a timestamp and nothing a person could be named by,
 * with the suffix and extension its export mode adds.
 */
export const NAME_FREE_FILENAME =
  /^whatsapp-visible-status-\d{8}T\d{6}Z(?:-muted|_frame_\d{2,}-\d{2})?\.(?:jpg|png|webp|mp4)$/u;

export function nameFreeFilename(capturedAt: number, mimeType: WhatsAppMimeType): string {
  const stamp = new Date(capturedAt)
    .toISOString()
    .replace(/[-:]/gu, '')
    .replace(/\.\d{3}Z$/u, 'Z');
  return `whatsapp-visible-status-${stamp}.${extensionForWhatsAppMime(mimeType)}`;
}

function splitExtension(filename: string): readonly [stem: string, extension: string] {
  const extensionIndex = filename.lastIndexOf('.');
  if (extensionIndex <= 0) return [filename, ''];
  return [filename.slice(0, extensionIndex), filename.slice(extensionIndex)];
}

export function silentFilename(filename: string): string {
  const [stem, extension] = splitExtension(filename);
  return `${stem}-muted${extension}`;
}

function jpegFilename(filename: string): string {
  return `${splitExtension(filename)[0]}.jpg`;
}

export function whatsappExportSelection(
  item: WhatsAppExportItem,
  choice: WhatsAppExportChoice,
  directFilename: string
): WhatsAppExportSelection {
  if (item.kind === 'photo')
    return {
      mode: 'direct',
      filename: item.edited ? jpegFilename(directFilename) : directFilename,
    };
  switch (choice.mode) {
    case 'frame':
      return {
        mode: 'frame',
        filename: frameFilename(splitExtension(directFilename)[0], choice.timestampSeconds),
        frameTimestampSeconds: choice.timestampSeconds,
      };
    case 'silent':
      return { mode: 'silent', filename: silentFilename(directFilename) };
    case 'direct':
      return { mode: 'direct', filename: directFilename };
  }
}
