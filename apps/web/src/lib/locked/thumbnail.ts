/**
 * A locked file's thumbnail and size, made here in the browser (the server never sees the
 * file): images through createImageBitmap, videos from a frame a second in. Anything the
 * browser can't decode (HEIC, RAW, documents) simply has no thumbnail.
 */

const LONGEST_SIDE = 480;
const TIMEOUT_MS = 15_000;

export interface MediaInfo {
  /** WebP (or PNG where the browser can't write WebP), at most 480 px on its longest side. */
  thumb: Uint8Array<ArrayBuffer> | null;
  width?: number;
  height?: number;
  durationMs?: number;
}

async function encode(source: CanvasImageSource, width: number, height: number) {
  const scale = Math.min(1, LONGEST_SIDE / Math.max(width, height));
  const w = Math.max(1, Math.round(width * scale));
  const h = Math.max(1, Math.round(height * scale));
  const canvas = new OffscreenCanvas(w, h);
  const context = canvas.getContext('2d');
  if (!context) return null;
  context.drawImage(source, 0, 0, w, h);
  const blob = await canvas.convertToBlob({ type: 'image/webp', quality: 0.8 });
  return new Uint8Array(await blob.arrayBuffer());
}

async function fromImage(file: File): Promise<MediaInfo> {
  const bitmap = await createImageBitmap(file);
  try {
    return {
      thumb: await encode(bitmap, bitmap.width, bitmap.height),
      width: bitmap.width,
      height: bitmap.height,
    };
  } finally {
    bitmap.close();
  }
}

function waitFor(video: HTMLVideoElement, event: 'loadedmetadata' | 'seeked'): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = window.setTimeout(() => reject(new Error('timed out')), TIMEOUT_MS);
    video.addEventListener(
      event,
      () => {
        window.clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
    video.addEventListener(
      'error',
      () => {
        window.clearTimeout(timer);
        reject(new Error('the browser can’t play this video'));
      },
      { once: true },
    );
  });
}

async function fromVideo(file: File): Promise<MediaInfo> {
  const url = URL.createObjectURL(file);
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.preload = 'auto';
  try {
    video.src = url;
    await waitFor(video, 'loadedmetadata');
    const durationMs = Number.isFinite(video.duration) ? Math.round(video.duration * 1000) : undefined;
    const info: MediaInfo = {
      thumb: null,
      width: video.videoWidth,
      height: video.videoHeight,
      ...(durationMs !== undefined ? { durationMs } : {}),
    };
    if (!video.videoWidth) return info;
    video.currentTime = Math.min(1, (video.duration || 0) / 10);
    await waitFor(video, 'seeked');
    return { ...info, thumb: await encode(video, video.videoWidth, video.videoHeight) };
  } finally {
    video.removeAttribute('src');
    video.load();
    URL.revokeObjectURL(url);
  }
}

export async function describeFile(file: File): Promise<MediaInfo> {
  try {
    if (file.type.startsWith('image/')) return await fromImage(file);
    if (file.type.startsWith('video/')) return await fromVideo(file);
  } catch {
    // Not decodable here: stored all the same, just without a thumbnail.
  }
  return { thumb: null };
}
