// The one place this extension chooses its media backend: FFmpeg and ffprobe,
// from OpenCut core checked out next to this repository.
export { createFfmpegBackend, type FfmpegBackend } from "../../../../core/ffmpeg/src/index.ts";
export { job, video, type Job, type MediaBackend } from "../../../../core/media/coding.ts";
