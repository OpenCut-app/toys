// An offer from an FFmpeg build with just these encoders, plus any of the
// extension's own converters named among them.
import { capabilitiesOf, type FfmpegBackend } from "../../../../core/ffmpeg/src/index.ts";
import type { Offer } from "../../host/engine.ts";
import type { Tools } from "../src/probe.ts";

const local = new Set(["markup", "document", "ocr", "transcribe", "archive", "mesh", "trace", "pdf"]);

export function installed(...names: string[]): Offer {
  return {
    media: capabilitiesOf({ encoders: new Set(names.filter((name) => !local.has(name))) }),
    operations: names.filter((name) => local.has(name)),
  };
}

/** The executables behind the backend, for building test media. */
export function executables(tools: Tools) {
  return (tools.media as FfmpegBackend).tools;
}
