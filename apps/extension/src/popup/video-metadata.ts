import { failureMessage } from '../errors/presentation';
import { isOperationFailure } from '../errors/contracts';
import { maximumFrameSecond } from '../frame-export/timestamp';
import { fetchMedia } from '../download/fetch-media';

const VIDEO_METADATA_UNAVAILABLE = 'Could not load video metadata. Retry.';

export async function loadLocalVideo(
  url: string
): Promise<{ objectUrl: string; durationSeconds: number } | { error: string }> {
  let objectUrl: string | undefined;
  try {
    objectUrl = URL.createObjectURL(await fetchMedia(url));
    return { objectUrl, durationSeconds: await measureDuration(objectUrl) };
  } catch (cause) {
    if (objectUrl) URL.revokeObjectURL(objectUrl);
    return {
      error: isOperationFailure(cause) ? failureMessage(cause) : VIDEO_METADATA_UNAVAILABLE,
    };
  }
}

export async function loadVideoDuration(
  url: string
): Promise<{ durationSeconds: number } | { error: string }> {
  const video = await loadLocalVideo(url);
  if ('error' in video) return video;
  URL.revokeObjectURL(video.objectUrl);
  return { durationSeconds: video.durationSeconds };
}

function createExportVideo(src: string) {
  const exportVideo = document.createElement('video');
  exportVideo.src = src;
  exportVideo.muted = true;
  exportVideo.playsInline = true;
  exportVideo.crossOrigin = 'anonymous';
  return exportVideo;
}

function releaseVideo(video: HTMLVideoElement) {
  video.removeAttribute('src');
  video.load();
}

function measureDuration(src: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const video = createExportVideo(src);
    const cleanup = () => {
      video.removeEventListener('loadedmetadata', onLoadedMetadata);
      video.removeEventListener('error', onError);
      window.clearTimeout(timeout);
      releaseVideo(video);
    };
    const onLoadedMetadata = () => {
      const duration = video.duration;
      cleanup();
      if (maximumFrameSecond(duration) === undefined) reject(new Error('duration unavailable'));
      else resolve(duration);
    };
    const onError = () => {
      cleanup();
      reject(new Error('video metadata unavailable'));
    };
    const timeout = window.setTimeout(onError, 5_000);
    video.addEventListener('loadedmetadata', onLoadedMetadata, { once: true });
    video.addEventListener('error', onError, { once: true });
  });
}
