import { extensionForWhatsAppMime, type WhatsAppMimeType } from './limits.ts';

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
