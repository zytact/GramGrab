import { encodeBase64 } from './base64.ts';

const textEncoder = new TextEncoder();

export async function blobToDataUrl(blob: Blob): Promise<string> {
  const base64 = encodeBase64(new Uint8Array(await blob.arrayBuffer()));
  return `data:${blob.type || 'application/octet-stream'};base64,${base64}`;
}

export function jsonToDataUrl(value: unknown): string {
  const base64 = encodeBase64(textEncoder.encode(JSON.stringify(value, null, 2)));
  return `data:application/json;base64,${base64}`;
}
