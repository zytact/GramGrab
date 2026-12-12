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
