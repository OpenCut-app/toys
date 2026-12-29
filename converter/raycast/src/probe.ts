import { access, open, stat } from "node:fs/promises";
import { constants } from "node:fs";
import { homedir } from "node:os";
import { delimiter, extname, isAbsolute, join } from "node:path";
import type { Offer } from "../../host/engine.ts";
import { createFfmpegBackend, type MediaBackend } from "./backend.ts";
import { imageTask, type ImageReader } from "./images.ts";
import type { Source, Conversion } from "./formats.ts";
import { hintFor } from "./defaults.ts";
import { managedTools } from "./downloads.ts";

export interface Tools {
  cache: string;
  assets: string;
  /** The media backend, when FFmpeg is installed. */
  media?: MediaBackend<string>;
  /** What the engine may offer: the backend's capabilities and local converters. */
  offer: Offer;
}

export class MissingTools extends Error {
  constructor() {
    super("FFmpeg and ffprobe are needed for these files.");
  }
}

// Converters this extension runs itself, without the media backend.
const operations = ["markup", "document", "ocr", "transcribe", "archive", "mesh", "trace", "pdf"];

export function localTools(assets: string, cache: string): Tools {
  return { assets, cache, offer: { media: { read: [], write: [], pictures: [] }, operations } };
}

export function nativeOcr(path: string) {
  return /\.(?:png|jpe?g|jfif)$/i.test(path);
}

export function needsMediaTools(path: string, target?: Conversion) {
  if (!target) return true;
  if (target.format.kind === "model" || target.format.kind === "archive") return false;
  if (target.format.id === "txt" && (nativeOcr(path) || /\.svgz?$/i.test(path))) return false;
  return !(target.format.kind === "document" && (/\.pdf$/i.test(path) || hintFor(path, []).family === "markup"));
}

export async function findTools(
  folder?: string,
  assets = join(process.cwd(), "assets"),
  cache = join(homedir(), ".cache", "opencut-raycast"),
): Promise<Tools> {
  const windows = process.platform === "win32";
  const common = windows
    ? [join(homedir(), "AppData", "Local", "Microsoft", "WinGet", "Links"), join(homedir(), "scoop", "shims")]
    : ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin"];
  const dirs = folder ? [folder] : [...(process.env.PATH ?? "").split(delimiter), ...common, managedTools(cache)];
  for (const dir of new Set(dirs.filter(isAbsolute))) {
    const ffmpeg = join(dir, windows ? "ffmpeg.exe" : "ffmpeg");
    const ffprobe = join(dir, windows ? "ffprobe.exe" : "ffprobe");
    try {
      await access(ffmpeg, constants.X_OK);
      await access(ffprobe, constants.X_OK);
    } catch (error) {
      if (["ENOENT", "ENOTDIR", "EACCES"].includes((error as NodeJS.ErrnoException).code ?? "")) continue;
      throw error;
    }
    const media = await createFfmpegBackend({ ffmpeg, ffprobe });
    return { media, assets, cache, offer: { media: media.capabilities, operations } };
  }
  throw new MissingTools();
}

async function readHeader(path: string, length: number) {
  const file = await open(path, "r");
  try {
    const { buffer, bytesRead } = await file.read(Buffer.alloc(length), 0, length, 0);
    return buffer.subarray(0, bytesRead);
  } finally {
    await file.close();
  }
}

async function imageReader(path: string): Promise<ImageReader | undefined> {
  switch (extname(path).toLowerCase()) {
    case ".svg":
    case ".svgz":
      return "svg";
    case ".pdf":
      return "pdf";
    case ".webp": {
      const buffer = await readHeader(path, 21);
      if (buffer.toString("ascii", 8, 16) === "WEBPVP8X" && buffer[20] & 2) return "webp";
    }
  }
}

async function readImage(tools: Tools, path: string, reader: ImageReader, signal?: AbortSignal): Promise<Source> {
  const {
    width,
    height,
    frames = 1,
    durationMs = 0,
    pages,
  } = await imageTask(tools.assets, { task: "read", type: reader, path }, signal);
  return {
    path,
    reader,
    pages,
    kind: reader === "pdf" ? "document" : frames > 1 ? "video" : "image",
    durationMs,
    picture: { index: 0, width, height, fps: [frames * 1000, durationMs || 1000] },
  };
}

export async function inspect(tools: Tools, path: string, signal?: AbortSignal): Promise<Source> {
  if (!isAbsolute(path)) throw new Error("Choose a local file.");
  const item = await stat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") throw new Error("File not found. It may have moved or been renamed.");
    if (error.code === "EACCES" || error.code === "EPERM")
      throw new Error("Cannot read this file. Check its permissions.");
    throw error;
  });
  if (!item.isFile()) throw new Error("Choose a file instead of a folder.");
  signal?.throwIfAborted();
  const { family: kind, from } = hintFor(path, []);
  if (kind === "markup") return { path, kind, codec: from, durationMs: 0, size: item.size };
  if (kind === "archive" || kind === "model" || /\.(obj|fbx|glb|usdz|stl)$/i.test(path))
    return { path, kind: kind === "archive" ? "archive" : "model", durationMs: 0, size: item.size };
  if (!tools.media && nativeOcr(path)) {
    if (item.size > 256_000_000) throw new Error("Choose a picture smaller than 256 MB.");
    return { path, kind: "image", size: item.size, durationMs: 0 };
  }
  const reader = await imageReader(path);
  if (reader) return { ...(await readImage(tools, path, reader, signal)), size: item.size, codec: reader };
  if (!tools.media) throw new MissingTools();
  const { video, audio, subtitle, ...info } = await tools.media.probe(path, signal);
  if (!video && !audio && subtitle) {
    return {
      path,
      kind: "subtitle",
      size: item.size,
      codec: subtitle.codec,
      durationMs: 0,
      subtitle: { index: subtitle.index },
    };
  }
  if (!video && !audio) throw new Error("This file has no convertible picture, sound or subtitles.");
  return {
    path,
    size: item.size,
    codec: video?.codec ?? audio?.codec,
    contentId: info.tags["com.apple.quicktime.content.identifier"],
    kind: video?.still && !audio ? "image" : video ? "video" : "audio",
    durationMs: info.duration_ms,
    picture: video
      ? { index: video.index, width: video.width, height: video.height, fps: [video.frame_rate_n, video.frame_rate_d] }
      : undefined,
    sound: audio
      ? { index: audio.index, sampleRate: audio.sample_rate, channels: audio.channels, codec: audio.codec }
      : undefined,
  };
}
