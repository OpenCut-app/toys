import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { Source } from "./formats.ts";
import { localInput } from "./probe.ts";

const execute = promisify(execFile);
const width = 64;
const pixels = width * 36;
const samples = 96;

// For short clips use frame numbers so variable delays, low rates and
// non-seekable animations all choose the exact frame that was scored.
export type Frame = { index: number } | { seconds: number };

function features(gray: Buffer) {
  let total = 0,
    squares = 0,
    edges = 0,
    visible = 0;
  const histogram = new Float64Array(16);
  for (let i = 0; i < pixels; i++) {
    const value = gray[i];
    histogram[value >> 4]++;
    total += value;
    squares += value * value;
    if (value > 18 && value < 242) visible++;
    if (i % width) edges += Math.abs(gray[i - 1] - value);
    if (i >= width) edges += Math.abs(gray[i - width] - value);
  }
  const mean = total / pixels;
  const contrast = Math.sqrt(Math.max(0, squares / pixels - mean * mean));
  const detail = Math.min(1, edges / (pixels * 22));
  // A hard cut to a white slide or black leader should lose to real content.
  const exposure = Math.min(1, mean / 45, (255 - mean) / 35);
  const score = 2 * exposure + visible / pixels + Math.min(1, contrast / 45) + detail;
  return { histogram, score, blank: mean < 12 || mean > 248 };
}

async function sample(ffmpeg: string, source: Source, signal: AbortSignal, stride: number, seconds?: number) {
  signal.throwIfAborted();
  const filters = stride > 1 ? ["select=not(mod(n\\," + stride + "))"] : [];
  filters.push("scale=64:36:flags=area", "format=gray");
  const count = seconds === undefined ? samples : 1;
  const { stdout } = await execute(
    ffmpeg,
    [
      "-hide_banner",
      "-nostdin",
      "-v",
      "error",
      "-filter_threads",
      "1",
      ...localInput,
      ...(seconds === undefined ? [] : ["-ss", String(seconds)]),
      "-i",
      source.path,
      "-map",
      "0:" + source.picture!.index,
      "-vf",
      filters.join(","),
      "-fps_mode",
      "passthrough",
      "-frames:v",
      String(count),
      "-threads:v",
      "1",
      "-f",
      "rawvideo",
      "pipe:1",
    ],
    { encoding: "buffer", signal, windowsHide: true, maxBuffer: pixels * samples + 4096 },
  );
  return Array.from({ length: Math.floor(stdout.length / pixels) }, (_, i) =>
    features(stdout.subarray(i * pixels, (i + 1) * pixels)),
  );
}

export async function representativeFrame(
  ffmpeg: string,
  source: Source,
  signal: AbortSignal,
): Promise<Frame | undefined> {
  const candidates: (ReturnType<typeof features> & { frame: Frame })[] = [];
  if (source.durationMs > 20000 && !source.reader && !/\.(gif|apng|avif|png)$/i.test(source.path)) {
    // Seek into long recordings instead of decoding minutes or hours of video.
    for (const fraction of [0.5, 0.28, 0.72, 0.13, 0.87, 0.4, 0.6, 0.04, 0.96]) {
      const seconds = Math.round(source.durationMs * fraction) / 1000;
      const [preview] = await sample(ffmpeg, source, signal, 1, seconds).catch(() => {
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
    const stride =
      frames && (source.durationMs <= 20000 || source.reader) ? Math.max(1, Math.ceil(frames / samples)) : 4;
    const previews = await sample(ffmpeg, source, signal, stride);
    previews.forEach((preview, index) => candidates.push({ ...preview, frame: { index: index * stride } }));
  }
  // Favor the look that recurs through the clip over a single sharp flash.
  const visible = candidates.filter((candidate) => !candidate.blank);
  const pool = visible.length ? visible : candidates;
  const typical = new Float64Array(16);
  for (const candidate of pool)
    candidate.histogram.forEach((count, i) => {
      typical[i] += count / pool.length;
    });
  let best: Frame | undefined,
    high = -Infinity;
  for (const [index, candidate] of pool.entries()) {
    const overlap = candidate.histogram.reduce((sum, count, i) => sum + Math.min(count, typical[i]), 0) / pixels;
    const center = 1 - Math.abs((index + 0.5) / pool.length - 0.5) * 2;
    const score = candidate.score + overlap + ("index" in candidate.frame ? center * 0.15 : 0);
    if (score > high) {
      high = score;
      best = candidate.frame;
    }
  }
  return best;
}
