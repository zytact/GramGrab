import {
  ALL_FORMATS,
  BlobSource,
  canEncodeVideo,
  Conversion,
  EncodedPacketSink,
  EncodedVideoPacketSource,
  Input,
  Mp4OutputFormat,
  Output,
  QUALITY_VERY_HIGH,
  StreamTarget,
  type ConversionVideoOptions,
  type Target,
  type CropRectangle,
  type InputVideoTrack,
} from 'mediabunny';
import type { OperationId, RequestId } from '../download/contracts.ts';
import { isOperationFailure, OperationFailure, instagramFailure } from '../errors/contracts.ts';
import { SilentPreflight } from './contracts.ts';
import { combineRotations, swapsAxes, type Rotation } from '../rotation/contracts.ts';
import { cropPixels, type Crop } from '../crop/contracts.ts';
import {
  createOutput,
  readInput,
  readOutput,
  removeGeneratedOutput,
  removeOutput,
} from './opfs.ts';
import { FAILURE_PRESENTATION } from '../errors/presentation.ts';

const mp4 = new Mp4OutputFormat({ fastStart: false });

function inputFromFile(file: Blob) {
  return new Input({
    formats: ALL_FORMATS,
    source: new BlobSource(file, { maxCacheSize: 2 ** 21 }),
  });
}

async function withInput<T>(file: Blob, use: (input: Input) => Promise<T>): Promise<T> {
  const input = inputFromFile(file);
  try {
    return await use(input);
  } finally {
    input.dispose();
  }
}

export async function inspectSilentVideo(
  operationId: OperationId,
  requestId: RequestId,
  file: Blob
): Promise<SilentPreflight> {
  try {
    return await withInput(file, input => inspectInput(operationId, requestId, input));
  } catch (cause) {
    if (isOperationFailure(cause)) throw cause;
    throw instagramFailure('SILENT_INPUT_INSPECTION_FAILED', 'silent-inspection', cause);
  }
}

async function inspectInput(
  operationId: OperationId,
  requestId: RequestId,
  input: Input
): Promise<SilentPreflight> {
  const video = await input.getPrimaryVideoTrack();
  if (!video) throw instagramFailure('SILENT_SOURCE_NO_VIDEO', 'silent-inspection');
  const [audio, codec, duration, sourceBitrate, width, height] = await Promise.all([
    input.getAudioTracks(),
    video.getCodec(),
    video.getDurationFromMetadata(),
    video.getBitrate(),
    video.getDisplayWidth(),
    video.getDisplayHeight(),
  ]);
  const copyCompatible = codec !== null && mp4.getSupportedVideoCodecs().includes(codec);
  return SilentPreflight.make({
    requestId,
    operationId,
    audioTrackCount: audio.length,
    videoCodec: codec ?? 'unknown',
    durationSeconds: duration ?? 0,
    ...(sourceBitrate ? { sourceBitrate } : {}),
    width,
    height,
    copyCompatible,
    ...(!copyCompatible
      ? { reason: `The ${codec ?? 'unknown'} video codec requires H.264 re-encoding.` }
      : {}),
  });
}

/** What processing changes in a video: a turn, a crop, and whether its audio survives. */
export interface VideoEdits {
  readonly rotation?: Rotation;
  readonly crop?: Crop;
  readonly keepAudio: boolean;
}

/**
 * The crop in pixels of the turned frame. H.264 encodes whole 2 by 2 chroma blocks, so both sides
 * round down to even.
 */
export function evenCropRectangle(
  crop: Crop,
  rotation: Rotation | undefined,
  width: number,
  height: number
): CropRectangle {
  const turned = swapsAxes(rotation) ? { width: height, height: width } : { width, height };
  const area = cropPixels(crop, turned.width, turned.height);
  const even = (side: number) => Math.max(2, side - (side % 2));
  return { left: area.x, top: area.y, width: even(area.width), height: even(area.height) };
}

export async function processSilentVideo(
  operationId: OperationId,
  requestId: RequestId,
  transcode: boolean,
  edits: VideoEdits,
  onProgress: (progress: number) => void
): Promise<{ opfsName?: string }> {
  return withInput(await readInput(operationId), async input => {
    const preflight = await inspectInput(operationId, requestId, input);
    if (preflight.audioTrackCount === 0 && !edits.rotation && !edits.crop) return {};
    if ((!preflight.copyCompatible || edits.crop) && !transcode)
      throw instagramFailure('SILENT_COPY_FAILED', 'silent-copy');
    const owned = await createOutput(operationId);
    try {
      await writeProcessedInput(
        input,
        new StreamTarget(owned.writable),
        preflight.durationSeconds,
        transcode,
        edits,
        onProgress
      );
      await validateProcessedVideo(await readOutput(owned.name), edits.keepAudio);
      return { opfsName: owned.name };
    } catch (error) {
      const failure = normalizeProcessingFailure(error, transcode);
      await cleanFailedOutput(owned.name, failure);
      throw failure;
    }
  });
}

export function writeProcessedVideo(
  file: Blob,
  target: Target,
  duration: number,
  transcode: boolean,
  edits: VideoEdits,
  onProgress: (progress: number) => void
): Promise<void> {
  return withInput(file, input =>
    writeProcessedInput(input, target, duration, transcode, edits, onProgress)
  );
}

async function writeProcessedInput(
  input: Input,
  target: Target,
  duration: number,
  transcode: boolean,
  edits: VideoEdits,
  onProgress: (progress: number) => void
): Promise<void> {
  if (transcode) return transcodeVideo(input, target, edits, onProgress);
  return copyVideo(input, target, duration, edits.rotation, onProgress);
}

function normalizeProcessingFailure(error: unknown, transcode: boolean): OperationFailure {
  if (isOperationFailure(error)) return error;
  return instagramFailure(
    transcode ? 'SILENT_REENCODE_FAILED' : 'SILENT_COPY_FAILED',
    transcode ? 'silent-reencode' : 'silent-copy',
    error
  );
}

export async function cleanFailedOutput(name: string, failure: OperationFailure): Promise<void> {
  if (FAILURE_PRESENTATION[failure.code].retainSilentInput) return removeGeneratedOutput(name);
  return removeOutput(name);
}

async function copyVideo(
  input: Input,
  target: Target,
  duration: number,
  rotation: Rotation | undefined,
  onProgress: (progress: number) => void
) {
  const track = await input.getPrimaryVideoTrack();
  const codec = await track?.getCodec();
  if (!track || !codec) throw instagramFailure('SILENT_SOURCE_NO_VIDEO', 'silent-copy');
  const source = new EncodedVideoPacketSource(codec);
  const output = new Output({ format: mp4, target });
  output.addVideoTrack(source, {
    rotation: combineRotations(await track.getRotation(), rotation),
  });
  await output.start();
  const meta = { decoderConfig: (await track.getDecoderConfig()) ?? undefined };
  for await (const packet of new EncodedPacketSink(track).packets(undefined, undefined, {
    verifyKeyPackets: true,
  })) {
    await source.add(packet, meta);
    onProgress(duration > 0 ? Math.min(1, (packet.timestamp + packet.duration) / duration) : 0);
  }
  source.close();
  await output.finalize();
}

/** The re-encoded video track: H.264 near the source bitrate, turned and then cropped. */
async function videoConversion(
  track: InputVideoTrack,
  { rotation, crop }: VideoEdits
): Promise<ConversionVideoOptions> {
  const sourceBitrate = await track.getBitrate();
  return {
    codec: 'avc',
    bitrate: sourceBitrate ? Math.ceil(sourceBitrate * 1.2) : QUALITY_VERY_HIGH,
    ...(rotation ? { rotate: rotation } : {}),
    ...(crop
      ? {
          crop: evenCropRectangle(
            crop,
            rotation,
            await track.getDisplayWidth(),
            await track.getDisplayHeight()
          ),
        }
      : {}),
  };
}

async function transcodeVideo(
  input: Input,
  target: Target,
  edits: VideoEdits,
  onProgress: (progress: number) => void
) {
  if (!(await canEncodeVideo('avc')))
    throw instagramFailure('SILENT_H264_ENCODER_UNAVAILABLE', 'silent-reencode');
  const track = await input.getPrimaryVideoTrack();
  if (!track) throw instagramFailure('SILENT_SOURCE_NO_VIDEO', 'silent-reencode');
  const output = new Output({ format: mp4, target });
  const conversion = await Conversion.init({
    input,
    output,
    video: await videoConversion(track, edits),
    audio: edits.keepAudio ? {} : { discard: true },
    showWarnings: false,
  });
  const lostAudio =
    edits.keepAudio && conversion.discardedTracks.some(discarded => discarded.track.isAudioTrack());
  if (!conversion.isValid || lostAudio)
    throw instagramFailure('SILENT_SOURCE_CONVERSION_UNSUPPORTED', 'silent-reencode');
  conversion.onProgress = onProgress;
  await conversion.execute();
}

export async function validateProcessedVideo(file: Blob, keepAudio: boolean): Promise<void> {
  const input = new Input({ formats: ALL_FORMATS, source: new BlobSource(file) });
  try {
    if (!(await input.getPrimaryVideoTrack()))
      throw instagramFailure('SILENT_OUTPUT_NO_VIDEO', 'silent-validation');
    if (!keepAudio && (await input.getAudioTracks()).length !== 0)
      throw instagramFailure('SILENT_OUTPUT_HAS_AUDIO', 'silent-validation');
  } finally {
    input.dispose();
  }
}
