// The one place this page chooses its media backend: Mediabunny with the
// browser's WebCodecs, from OpenCut core checked out next to this repository.
import { canEncodeAudio, type AudioCodec } from "mediabunny";
import { createMediabunnyBackend } from "../../../../core/mediabunny/src/index.ts";

export { job, reads, video, type Info, type Job, type MediaBackend } from "../../../../core/media/coding.ts";

// Mediabunny's own WebAssembly encoders, for sound this browser cannot encode
// itself. Each loads only when needed. Registered before the backend is
// created, they are part of what it reports.
const extensions: [AudioCodec, () => Promise<void>][] = [
  ["mp3", () => import("@mediabunny/mp3-encoder").then((m) => m.registerMp3Encoder())],
  ["aac", () => import("@mediabunny/aac-encoder").then((m) => m.registerAacEncoder())],
  ["flac", () => import("@mediabunny/flac-encoder").then((m) => m.registerFlacEncoder())],
];

export async function createBackend() {
  await Promise.all(
    extensions.map(async ([codec, register]) => {
      if (!(await canEncodeAudio(codec))) await register().catch(() => {});
    }),
  );
  return createMediabunnyBackend();
}
