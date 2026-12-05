import { WHATSAPP_MAX_CHUNK_BYTES } from './limits.ts';

const BASE64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const CANONICAL_BASE64 = /^[A-Za-z0-9+/]*={0,2}$/u;

function paddingLength(value: string): 0 | 1 | 2 {
  if (value.endsWith('==')) return 2;
  return value.endsWith('=') ? 1 : 0;
}

function hasZeroTrailingBits(value: string, padding: 0 | 1 | 2): boolean {
  if (padding === 0) return true;
  const lastSextet = BASE64_ALPHABET.indexOf(value.charAt(value.length - padding - 1));
  return (lastSextet & (padding === 2 ? 0b1111 : 0b11)) === 0;
}

export function canonicalBase64ChunkLength(value: string): number | undefined {
  if (
    value.length === 0 ||
    value.length % 4 !== 0 ||
    value.length > Math.ceil(WHATSAPP_MAX_CHUNK_BYTES / 3) * 4 ||
    !CANONICAL_BASE64.test(value)
  )
    return undefined;
  const padding = paddingLength(value);
  const decodedLength = (value.length / 4) * 3 - padding;
  return decodedLength <= WHATSAPP_MAX_CHUNK_BYTES && hasZeroTrailingBits(value, padding)
    ? decodedLength
    : undefined;
}

export function isCanonicalBase64Chunk(value: string): boolean {
  return canonicalBase64ChunkLength(value) !== undefined;
}

export function decodeCanonicalBase64(value: string): Uint8Array<ArrayBuffer> | undefined {
  if (!isCanonicalBase64Chunk(value)) return undefined;
  return 'fromBase64' in Uint8Array ? Uint8Array.fromBase64(value) : decodeWithAtob(value);
}

function decodeWithAtob(value: string): Uint8Array<ArrayBuffer> {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

export function encodeBase64(bytes: Uint8Array): string {
  return 'toBase64' in Uint8Array.prototype ? bytes.toBase64() : encodeWithBtoa(bytes);
}

function encodeWithBtoa(bytes: Uint8Array): string {
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += 8_192) {
    binary += String.fromCharCode(
      ...bytes.subarray(offset, Math.min(offset + 8_192, bytes.length))
    );
  }
  return btoa(binary);
}
