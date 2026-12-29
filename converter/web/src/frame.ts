// The frame a still picture of a movie keeps: the scoring of the Raycast
// extension's frame.ts, for a backend that reads Blobs instead of paths.
import type { MediaBackend } from "./backend.ts";
import type { Source } from "./inspect.ts";

const width = 64;
const pixels = width * 36;
const samples = 96;

// Short clips use frame numbers, so the frame that was scored is the one kept.
export type Frame = { index: number } | { seconds: number };

export function features(gray: Uint8Array) {
  let total = 0,
    squares = 0,
    edges = 0,
    visible = 0;
  const histogram = new Float64Array(16);
  for (let i = 0; i < pixels; i++) {
    const value = gray[i]!;
    histogram[value >> 4]!++;
    total += value;
    squares += value * value;
    if (value > 18 && value < 242) visible++;
    if (i % width) edges += Math.abs(gray[i - 1]! - value);
    if (i >= width) edges += Math.abs(gray[i - width]! - value);
  }
  const mean = total / pixels;
  const contrast = Math.sqrt(Math.max(0, squares / pixels - mean * mean));
  const detail = Math.min(1, edges / (pixels * 22));
  // A hard cut to a white slide or black leader should lose to real content.
  const exposure = Math.min(1, mean / 45, (255 - mean) / 35);
  const score = 2 * exposure + visible / pixels + Math.min(1, contrast / 45) + detail;
  return { histogram, score, blank: mean < 12 || mean > 248 };
}

async function sample(media: MediaBackend<Blob>, source: Source, signal: AbortSignal, stride: number, seconds?: number) {
  const request = {
    stream: source.picture!.index,
    width,
    height: pixels / width,
    count: seconds === undefined ? samples : 1,
    every: stride,
    seek_ms: seconds === undefined ? 0 : Math.round(seconds * 1000),
  };
  return (await media.frames(source.file, request, signal)).map(features);
}

export async function representativeFrame(media: MediaBackend<Blob>, source: Source, signal: AbortSignal) {
  const candidates: (ReturnType<typeof features> & { frame: Frame })[] = [];
  if (source.durationMs > 20000) {
    // Seek into long recordings instead of decoding minutes or hours of video.
    for (const fraction of [0.5, 0.28, 0.72, 0.13, 0.87, 0.4, 0.6, 0.04, 0.96]) {
      const seconds = Math.round(source.durationMs * fraction) / 1000;
      const [preview] = await sample(media, source, signal, 1, seconds).catch(() => {
        signal.throwIfAborted();
        return [];
      });
      if (preview) candidates.push({ ...preview, frame: { seconds } });
      if (candidates.filter((candidate) => !candidate.blank).length >= 5) break;
    }
  }
  if (!candidates.length || candidates.every((candidate) => candidate.blank)) {
    const [n, d] = source.picture!.fps;
    const frames = (source.durationMs * n) / (1000 * d);
    const stride = frames && source.durationMs <= 20000 ? Math.max(1, Math.ceil(frames / samples)) : 4;
    const previews = await sample(media, source, signal, stride);
    previews.forEach((preview, index) => candidates.push({ ...preview, frame: { index: index * stride } }));
  }
  return pickFrame(candidates);
}

// Favor the look that recurs through the clip over a single sharp flash.
export function pickFrame(candidates: (ReturnType<typeof features> & { frame: Frame })[]) {
  const visible = candidates.filter((candidate) => !candidate.blank);
  const pool = visible.length ? visible : candidates;
  const typical = new Float64Array(16);
  for (const candidate of pool) candidate.histogram.forEach((count, i) => (typical[i]! += count / pool.length));
  let best: Frame | undefined,
    high = -Infinity;
  for (const [index, candidate] of pool.entries()) {
    const overlap = candidate.histogram.reduce((sum, count, i) => sum + Math.min(count, typical[i]!), 0) / pixels;
    const center = 1 - Math.abs((index + 0.5) / pool.length - 0.5) * 2;
    const score = candidate.score + overlap + ("index" in candidate.frame ? center * 0.15 : 0);
    if (score > high) {
      high = score;
      best = candidate.frame;
    }
  }
  return best;
}
