const HEADER_BYTES = 4;
const MAX_FRAME_BYTES = 16 * 1024 * 1024;
const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

export class FrameDecoder {
  private pending: Uint8Array[] = [];
  private pendingBytes = 0;

  constructor(private readonly maxFrameBytes = MAX_FRAME_BYTES) {}

  push(chunk: Uint8Array): Uint8Array[] {
    this.pending.push(chunk);
    this.pendingBytes += chunk.length;
    if (this.pendingBytes < this.bytesThroughNextFrame()) return [];

    const buffer = concatenated(this.pending, this.pendingBytes);
    const frames: Uint8Array[] = [];
    let offset = 0;
    while (buffer.length - offset >= HEADER_BYTES) {
      const end = offset + HEADER_BYTES + this.frameLength(buffer, offset);
      if (end > buffer.length) break;
      frames.push(buffer.subarray(offset + HEADER_BYTES, end));
      offset = end;
    }
    const rest = buffer.subarray(offset);
    this.pending = rest.length === 0 ? [] : [rest];
    this.pendingBytes = rest.length;
    return frames;
  }

  finish(): void {
    if (this.pendingBytes !== 0) throw new Error('Stream ended with an incomplete frame.');
  }

  private bytesThroughNextFrame(): number {
    const [first] = this.pending;
    return first && first.length >= HEADER_BYTES
      ? HEADER_BYTES + this.frameLength(first, 0)
      : HEADER_BYTES;
  }

  private frameLength(bytes: Uint8Array, offset: number): number {
    const length = new DataView(bytes.buffer, bytes.byteOffset + offset, HEADER_BYTES).getUint32(
      0,
      true
    );
    if (length > this.maxFrameBytes) throw new Error(`Frame exceeds ${this.maxFrameBytes} bytes.`);
    return length;
  }
}

function concatenated(chunks: readonly Uint8Array[], length: number): Uint8Array {
  const buffer = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    buffer.set(chunk, offset);
    offset += chunk.length;
  }
  return buffer;
}

export function encodeFrame(payload: Uint8Array): Uint8Array {
  if (payload.length > MAX_FRAME_BYTES) throw new Error(`Frame exceeds ${MAX_FRAME_BYTES} bytes.`);
  const framed = new Uint8Array(HEADER_BYTES + payload.length);
  new DataView(framed.buffer).setUint32(0, payload.length, true);
  framed.set(payload, HEADER_BYTES);
  return framed;
}

export const encodeJsonFrame = (value: unknown): Uint8Array =>
  encodeFrame(textEncoder.encode(JSON.stringify(value)));

export const decodeJsonFrame = (payload: Uint8Array): unknown =>
  JSON.parse(textDecoder.decode(payload));
