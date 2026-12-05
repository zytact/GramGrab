import { FastCheck as fc } from 'effect';
import { describe, expect, it } from 'vite-plus/test';
import { decodeJsonFrame, encodeFrame, encodeJsonFrame, FrameDecoder } from '../src/index.ts';

describe('length-prefixed framing', () => {
  it('decodes fragmented and adjacent frames', () => {
    const first = encodeJsonFrame({ value: 1 });
    const second = encodeJsonFrame({ value: 2 });
    const combined = new Uint8Array(first.length + second.length);
    combined.set(first);
    combined.set(second, first.length);
    const decoder = new FrameDecoder();

    expect(decoder.push(combined.slice(0, 3))).toEqual([]);
    const frames = decoder.push(combined.slice(3));
    expect(frames.map(decodeJsonFrame)).toEqual([{ value: 1 }, { value: 2 }]);
    expect(() => decoder.finish()).not.toThrow();
  });

  it('rejects malformed lengths and incomplete frames', () => {
    const oversized = new Uint8Array([1, 0, 0, 1]);
    expect(() => new FrameDecoder().push(oversized)).toThrow(/exceeds/);
    const decoder = new FrameDecoder();
    decoder.push(encodeJsonFrame({ ok: true }).slice(0, 5));
    expect(() => decoder.finish()).toThrow(/incomplete/);
  });
});

const payloads = fc.array(fc.uint8Array({ maxLength: 64 }), { maxLength: 8 });
const cuts = fc.array(fc.nat(), { maxLength: 8 });

function stream(frames: readonly Uint8Array[]): Uint8Array {
  return new Uint8Array(frames.flatMap(frame => [...encodeFrame(frame)]));
}

function pieces(bytes: Uint8Array, at: readonly number[]): Uint8Array[] {
  const bounds = [...new Set([0, ...at.map(cut => cut % (bytes.length + 1)), bytes.length])].sort(
    (a, b) => a - b
  );
  return bounds.slice(1).map((end, index) => bytes.slice(bounds[index], end));
}

describe('framing properties', () => {
  it('decodes the same frames however the stream is cut', () => {
    fc.assert(
      fc.property(payloads, cuts, (frames, at) => {
        const decoder = new FrameDecoder();
        const decoded = pieces(stream(frames), at).flatMap(piece => decoder.push(piece));
        expect(decoded).toEqual(frames);
        expect(() => decoder.finish()).not.toThrow();
      })
    );
  });

  it('reports a stream that ends inside a frame', () => {
    fc.assert(
      fc.property(
        payloads.filter(frames => frames.length > 0),
        fc.nat(),
        (frames, cut) => {
          const bytes = stream(frames);
          const lastFrameBytes = 4 + frames.at(-1)!.length;
          const decoder = new FrameDecoder();
          decoder.push(bytes.slice(0, bytes.length - 1 - (cut % (lastFrameBytes - 1))));
          expect(() => decoder.finish()).toThrow(/incomplete/);
        }
      )
    );
  });

  it('refuses a declared length over its limit from the header alone', () => {
    fc.assert(
      fc.property(fc.nat({ max: 1 << 20 }), fc.integer({ min: 1, max: 1 << 20 }), (limit, over) => {
        const header = new Uint8Array(4);
        new DataView(header.buffer).setUint32(0, limit + over, true);
        expect(() => new FrameDecoder(limit).push(header)).toThrow(/exceeds/);
      })
    );
  });
});
