import { execFile } from "node:child_process";
import { access, open, stat } from "node:fs/promises";
import { constants } from "node:fs";
import { homedir } from "node:os";
import { delimiter, extname, isAbsolute, join } from "node:path";
import { promisify } from "node:util";
import { imageTask, type ImageReader } from "./images.ts";
import type { Source, Conversion } from "./formats.ts";
import { hintFor } from "./defaults.ts";
import { managedTools } from "./downloads.ts";

const execute = promisify(execFile);

export interface Tools {
  cache: string;
  assets: string;
  ffmpeg: string;
  ffprobe: string;
  encoders: Set<string>;
}

export class MissingTools extends Error {
  constructor() {
    super("FFmpeg and ffprobe are needed for these files.");
  }
}

const handlers = ["archive", "mesh", "text"];

export function localTools(assets: string, cache: string): Tools {
  return { assets, cache, ffmpeg: "", ffprobe: "", encoders: new Set(handlers) };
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
    const { stdout } = await execute(ffmpeg, ["-hide_banner", "-encoders"], { windowsHide: true });
    const encoders = new Set([...stdout.matchAll(/^ *[AVS]\S{5}\s+([\w-]+)/gm)].map((match) => match[1]));
    for (const handler of handlers) encoders.add(handler);
    return { ffmpeg, ffprobe, encoders, assets, cache };
  }
  throw new MissingTools();
}

interface Stream {
  index: number;
  codec_type: string;
  codec_name: string;
  width: number;
  height: number;
  avg_frame_rate: string;
  r_frame_rate: string;
  sample_aspect_ratio?: string;
  side_data_list?: { rotation?: number }[];
  disposition?: { attached_pic?: number };
  channels: number;
  sample_rate: string;
  duration?: string;
  nb_frames?: string;
}

interface Probe {
  streams: Stream[];
  format: { format_name: string; duration?: string; tags?: Record<string, string> };
}

function picture(stream: Stream): NonNullable<Source["picture"]> {
  const rate = [stream.avg_frame_rate, stream.r_frame_rate].find((r) => /^[1-9]\d*\/[1-9]\d*$/.test(r));
  const [n, d] = rate?.split("/").map(Number) ?? [0, 1];
  const [sarX, sarY] = stream.sample_aspect_ratio?.split(":").map(Number) ?? [];
  const width = sarX && sarY ? Math.round((stream.width * sarX) / sarY) : stream.width;
  const height = stream.height;
  const rotated = stream.side_data_list?.some(({ rotation }) => Math.abs(rotation ?? 0) % 180 === 90);
  return {
    index: stream.index,
    width: rotated ? height : width,
    height: rotated ? width : height,
    fps: [n, d],
  };
}

// Bound allocations during probing too. Decoding a single high-resolution
// photo can otherwise allocate a full set of frame buffers per CPU thread.
const maxPixels = 64_000_000;
export const localInput = [
  "-protocol_whitelist",
  "file",
  "-threads",
  "1",
  "-max_pixels",
  String(maxPixels),
  "-max_alloc",
  String(maxPixels * 4),
];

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

// APNG stores delays on individual frames and has no container duration.
async function animationDuration(tools: Tools, path: string, signal?: AbortSignal) {
  const { stdout } = await execute(
    tools.ffprobe,
    [
      "-v",
      "error",
      ...localInput,
      "-select_streams",
      "v:0",
      "-show_entries",
      "packet=pts_time,duration_time",
      "-of",
      "csv=p=0",
      "-i",
      path,
    ],
    { windowsHide: true, signal, maxBuffer: 16 * 1024 * 1024 },
  );
  const [start, delay] = stdout.trimEnd().split("\n").at(-1)!.split(",").map(Number);
  return start + delay;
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
  if (!tools.ffprobe && nativeOcr(path)) {
    if (item.size > 256_000_000) throw new Error("Choose a picture smaller than 256 MB.");
    return { path, kind: "image", size: item.size, durationMs: 0 };
  }
  const reader = await imageReader(path);
  if (reader) return { ...(await readImage(tools, path, reader, signal)), size: item.size, codec: reader };
  const { stdout } = await execute(
    tools.ffprobe,
    [
      "-v",
      "error",
      ...localInput,
      "-show_entries",
      "format=format_name,duration:format_tags=com.apple.quicktime.content.identifier:stream=index,codec_type,codec_name,width,height,sample_aspect_ratio,avg_frame_rate,r_frame_rate,duration,nb_frames,channels,sample_rate:stream_disposition=attached_pic:stream_side_data=rotation",
      "-of",
      "json",
      "-i",
      path,
    ],
    { windowsHide: true, signal },
  ).catch((error) => {
    signal?.throwIfAborted();
    throw new Error("Cannot read this media file. It may be damaged or unsupported.", { cause: error });
  });
  const { streams, format }: Probe = JSON.parse(stdout);
  const pictures = streams.filter(
    (s) => s.codec_type === "video" && !s.disposition?.attached_pic && s.width && s.height,
  );
  // Animated AVIF stores both a primary still and a timed track.
  const video = pictures.find((s) => Number(s.nb_frames) > 1) ?? pictures[0];
  const audio = streams.find((s) => s.codec_type === "audio" && s.channels);
  const subtitle = streams.find((s) => s.codec_type === "subtitle");
  if (!video && !audio && subtitle) {
    // FFprobe calls both legacy SSA and modern ASS streams "ass".
    const legacy =
      subtitle.codec_name === "ass" &&
      /^(?:ScriptType:\s*v4\.00|\[V4 Styles\])\s*$/im.test((await readHeader(path, 16384)).toString("utf8"));
    return {
      path,
      kind: "subtitle",
      size: item.size,
      codec: legacy ? "ssa" : subtitle.codec_name,
      durationMs: 0,
      subtitle: { index: subtitle.index },
    };
  }
  if (!video && !audio) throw new Error("This file has no convertible picture, sound or subtitles.");
  const pictureInfo = video && picture(video);
  if (pictureInfo && Math.max(pictureInfo.width * pictureInfo.height, video!.width * video!.height) > maxPixels) {
    throw new Error("The picture exceeds the 64-megapixel decoding limit.");
  }
  const still =
    video &&
    !audio &&
    (/^(image2|image2pipe|ico|.*_pipe)$/.test(format.format_name) ||
      (["gif", "apng"].includes(format.format_name) && Number(video.nb_frames) === 1) ||
      (["av1", "hevc"].includes(video.codec_name) && Number(video.nb_frames) === 1));
  let duration = [format.duration, video?.duration, audio?.duration]
    .map(Number)
    .find((s) => Number.isFinite(s) && s > 0);
  if (!duration && !still && format.format_name === "apng") duration = await animationDuration(tools, path, signal);
  return {
    path,
    size: item.size,
    codec: video?.codec_name ?? audio?.codec_name,
    contentId: format.tags?.["com.apple.quicktime.content.identifier"],
    kind: still ? "image" : video ? "video" : "audio",
    durationMs: duration ? Math.ceil(duration * 1000) : 0,
    picture: pictureInfo,
    sound: audio && {
      index: audio.index,
      sampleRate: Number(audio.sample_rate),
      channels: audio.channels,
      codec: audio.codec_name,
    },
  };
}
