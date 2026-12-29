import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, mkdtemp, rename, rm, stat, unlink, chmod } from "node:fs/promises";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { createGunzip } from "node:zlib";

// Only these public artifacts are fetched. Never send filenames or media.
export const speechModel = {
  name: "parakeet-unified-en-0.6b-Q8_0.gguf",
  url: "https://huggingface.co/handy-computer/parakeet-unified-en-0.6b-gguf/resolve/843b1b175ace04f5a89d379c79e2518c0d065b25/parakeet-unified-en-0.6b-Q8_0.gguf",
  sha256: "4b50b6dd862bf6e346929aaf4f5eaacec003bfa3f56462d6c874b41ef2f38795",
  size: 731357568,
};
export type DownloadProgress = (label: string) => void;

async function digest(path: string, signal: AbortSignal) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path, { signal })) hash.update(chunk);
  return hash.digest("hex");
}

async function download(
  url: string,
  path: string,
  sha256: string,
  size: number,
  signal: AbortSignal,
  progress: (fraction: number) => void,
) {
  signal.throwIfAborted();
  const response = await fetch(url, { signal, headers: { "accept-encoding": "identity" } });
  if (!response.ok || !response.body) throw new Error("Download failed (HTTP " + response.status + ").");
  const reader = response.body.getReader();
  async function* verifiedBytes() {
    const hash = createHash("sha256");
    let length = 0;
    let previous = -1;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        length += value.byteLength;
        if (length > size) throw new Error("Unexpected download size.");
        hash.update(value);
        const percent = Math.floor((length * 100) / size);
        if (percent > previous) {
          previous = percent;
          progress(length / size);
        }
        yield value;
      }
      if (length !== size || hash.digest("hex") !== sha256)
        throw new Error("Download failed its integrity check. Try again.");
    } finally {
      await reader.cancel().catch(() => undefined);
    }
  }
  await pipeline(verifiedBytes(), createWriteStream(path, { flags: "wx" }), { signal });
}

// Reuse a verified file across a batch as long as it hasn't been replaced or modified.
let verifiedModel: { path: string; mtime: number; ctime: number; ino: number } | undefined;

export async function ensureSpeechModel(cache: string, signal: AbortSignal, report: DownloadProgress) {
  const { name, url, size, sha256 } = speechModel;
  const target = join(cache, name);
  signal.throwIfAborted();
  const file = await stat(target).catch(() => undefined);
  if (file?.size === size) {
    if (
      verifiedModel?.path === target &&
      verifiedModel.mtime === file.mtimeMs &&
      verifiedModel.ctime === file.ctimeMs &&
      verifiedModel.ino === file.ino
    )
      return target;
    if ((await digest(target, signal)) === sha256) {
      verifiedModel = { path: target, mtime: file.mtimeMs, ctime: file.ctimeMs, ino: file.ino };
      return target;
    }
  }
  await mkdir(cache, { recursive: true });
  const temp = await mkdtemp(join(cache, ".speech-"));
  const staged = join(temp, name);
  try {
    report("Downloading English speech model · 731 MB");
    await download(url, staged, sha256, size, signal, (fraction) =>
      report("Downloading English speech model · " + Math.floor(fraction * 100) + "%"),
    );
    signal.throwIfAborted();
    await rename(staged, target);
  } catch (error) {
    signal.throwIfAborted();
    throw new Error(
      "Couldn’t download the English speech model. " +
        (error instanceof Error ? error.message : "Check your connection."),
      { cause: error },
    );
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
  return target;
}

// Pinned ffmpeg-static builds, installed only through the explicit setup action.
const builds: Record<string, [number, string, number, string]> = {
  "win32-x64": [
    29581307,
    "8883a3dffbd0a16cf4ef95206ea05283f78908dbfb118f73c83f4951dcc06d77",
    29521644,
    "f309e6223ad89d2fe54bccd420a7709b66fd27540674e92309578ed491a43c8d",
  ],
  "darwin-arm64": [
    19246198,
    "8923876afa8db5585022d7860ec7e589af192f441c56793971276d450ed3bbfa",
    19207077,
    "d986a8ec7b030899fe66a8a288ed809a3543338705a3ce178cfb85869c5d80be",
  ],
  "darwin-x64": [
    25296431,
    "929b375c1182d956c51f7ac25e0b2b0411fb01f6f407aa15c9758efeb4242106",
    25239438,
    "d4da574d6e2e197bd259b47d69cf262df9e312af24ad960444f6d806d3d4c186",
  ],
};
const platform = process.platform === "win32" ? "win32-x64" : process.platform + "-" + process.arch;
const release = "b6.1.1";
export const canInstallMediaTools = !!builds[platform];
export function managedTools(cache: string) {
  return join(cache, "ffmpeg-" + release + "-" + platform);
}

export async function installMediaTools(cache: string, signal: AbortSignal, report: DownloadProgress) {
  const build = builds[platform];
  if (!build) throw new Error("Choose an FFmpeg folder in extension preferences.");
  await mkdir(cache, { recursive: true });
  const temp = await mkdtemp(join(cache, ".media-"));
  try {
    for (const [name, size, hash] of [
      ["ffmpeg", build[0], build[1]],
      ["ffprobe", build[2], build[3]],
    ] as const) {
      const url =
        "https://github.com/eugeneware/ffmpeg-static/releases/download/" +
        release +
        "/" +
        name +
        "-" +
        platform +
        ".gz";
      const file = join(temp, name + (process.platform === "win32" ? ".exe" : ""));
      await download(url, file + ".gz", hash, size, signal, (fraction) =>
        report("Downloading " + name + " · " + Math.floor(fraction * 100) + "%"),
      );
      await pipeline(createReadStream(file + ".gz"), createGunzip(), createWriteStream(file, { flags: "wx" }), {
        signal,
      });
      await chmod(file, 0o755);
      await unlink(file + ".gz");
    }
    signal.throwIfAborted();
    await rename(temp, managedTools(cache));
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}
