// Reading a file: what it holds, in the planner's terms. Media goes through
// the backend; markup, PDFs, SVG pictures and 3D models through the page's
// own converters, chosen by the file's name as the Raycast extension does.
import type { Streams } from "../../host/engine.ts";
import { reads, type MediaBackend } from "./backend.ts";
import { baseName, hintFor, type Hint } from "./names.ts";
import type { Operations, PageSize } from "./operations/index.ts";

export interface Source extends Streams {
  file: File;
  /** The file's name without its extension, for the outputs. */
  base: string;
  codec?: string;
  reader?: Hint["reader"];
  /** The pages of a PDF. */
  pages?: PageSize[];
  /** An SVG picture, drawn once as PNG pixels for the media backend. */
  pixels?: Blob;
}

export interface Tools {
  backend: MediaBackend<Blob>;
  operations: Operations;
}

export async function inspect({ backend, operations }: Tools, file: File, signal: AbortSignal): Promise<Source> {
  const base = baseName(file.name);
  const { kind, reader } = hintFor(file.name);
  if (!file.size) throw new Error("This file is empty.");
  if (kind === "markup") return { file, base, kind, reader, codec: reader, durationMs: 0 };
  if (kind === "model") return { file, base, kind, durationMs: 0 };
  if (reader === "pdf") {
    const pages = await operations.pages(file, signal);
    if (!pages.length) throw new Error("This PDF has no pages.");
    const [first] = pages;
    return { file, base, kind: "document", reader, pages, durationMs: 0, picture: { index: 0, ...first!, fps: [0, 1] } };
  }
  if (reader === "svg") {
    const { png, width, height } = await operations.render(file, "svg", 0, signal);
    return { file, base, kind: "image", reader, pixels: png, durationMs: 0, picture: { index: 0, width, height, fps: [0, 1] } };
  }

  const info = await backend.probe(file, signal);
  const { capabilities } = backend;
  let { video, audio } = info;
  // A moving picture this backend cannot decode as video, such as an animated
  // GIF, is still a picture; a stream it cannot decode at all is left out.
  if (video && !video.still && !reads(capabilities, info.container, "video", video.codec))
    video = reads(capabilities, info.container, "image", video.codec) ? { ...video, still: true } : null;
  if (video?.still && !reads(capabilities, info.container, "image", video.codec)) video = null;
  if (audio && !reads(capabilities, info.container, "audio", audio.codec)) audio = null;
  if (!video && !audio) {
    if (info.subtitle) return { file, base, kind: "subtitle", codec: info.subtitle.codec, durationMs: 0, subtitle: { index: info.subtitle.index } };
    throw new Error(
      info.video || info.audio ? "This browser cannot decode this file’s streams." : "This file has no picture or sound to convert.",
    );
  }
  return {
    file,
    base,
    codec: video?.codec ?? audio?.codec,
    kind: video?.still && !audio ? "image" : video ? "video" : "audio",
    durationMs: info.duration_ms,
    picture: video
      ? { index: video.index, width: video.width, height: video.height, fps: [video.frame_rate_n, video.frame_rate_d] }
      : undefined,
    sound: audio ? { index: audio.index, sampleRate: audio.sample_rate, channels: audio.channels } : undefined,
  };
}
