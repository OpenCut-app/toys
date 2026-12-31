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

export function executables(tools: Tools) {
  return (tools.media as FfmpegBackend).tools;
}
