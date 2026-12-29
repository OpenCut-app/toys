import { spawn } from "node:child_process";
import { constants } from "node:fs";
import { copyFile, link, mkdir, mkdtemp, rm, rmdir, stat, unlink } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, extname, join } from "node:path";
import { representativeFrame, type Frame } from "./frame.ts";
import {
  bytes,
  encodingFor,
  formatTitle,
  outputCount,
  outputExtension,
  type Conversion,
  type Source,
} from "./formats.ts";
import { canReuseSource, type Plan, type Planner } from "./plan.ts";
import { imageTask, runWorker, type PdfPart } from "./images.ts";
import { repackZip } from "./archive.ts";
import { transcript } from "./speech.ts";
import type { DownloadProgress } from "./downloads.ts";
import { intermediate, wrapImage } from "./image-container.ts";
import { inspect, localInput, nativeOcr, type Tools } from "./probe.ts";

export interface Output {
  path: string;
  size: number;
  pageCount?: number;
  folder?: boolean;
}

function destination(source: string, options: Conversion) {
  switch (options.location) {
    case "source":
      return dirname(source);
    case "downloads":
      return join(homedir(), "Downloads");
    case "custom":
      if (!options.folder) throw new Error("Choose an output folder.");
      return options.folder;
  }
}

// Publish a completed file without an existence check that another writer could race.
async function publish(staged: string, directory: string, name: string, extension: string) {
  for (let index = 1; ; index++) {
    const suffix = index === 1 ? "" : ` (${index})`;
    const target = join(directory, `${name}${suffix}.${extension}`);
    try {
      await link(staged, target).catch((error: NodeJS.ErrnoException) => {
        // FAT volumes and some network shares do not support hard links.
        if (!["EPERM", "ENOTSUP", "EXDEV", "ENOSYS"].includes(error.code ?? "")) throw error;
        return copyFile(staged, target, constants.COPYFILE_EXCL);
      });
      return target;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
  }
}

function argumentsFor(source: Source, plan: Plan, file: string, pass: 0 | 1 | 2, frame?: Frame) {
  const args = [
    "-hide_banner",
    "-nostdin",
    "-v",
    "error",
    "-xerror",
    "-n",
    "-progress",
    "pipe:1",
    "-nostats",
    "-filter_threads",
    "1",
    ...localInput,
    ...(frame && "seconds" in frame ? ["-ss", String(frame.seconds)] : []),
    "-i",
    source.path,
    "-map_metadata",
    "-1",
    "-map_chapters",
    "-1",
  ];
  if (plan.subtitle_args.length) args.push("-map", `0:${source.subtitle!.index}`, ...plan.subtitle_args);
  if (plan.video_args.length && !source.picture && source.sound) {
    args.push(
      "-filter_complex_threads",
      "1",
      "-filter_complex",
      `[0:${source.sound.index}]showwaves=s=${plan.width}x${plan.height}:mode=cline:rate=30:colors=0x9b8cff|0x46dce7:scale=sqrt:draw=full,setsar=1[v]`,
      "-map",
      "[v]",
      ...plan.video_args,
      "-threads:v",
      "1",
    );
  } else if (plan.video_args.length) {
    const filters = [];
    if (frame && "index" in frame) filters.push(`select=eq(n\\,${frame.index})`);
    if (plan.fps_limit) filters.push(`fps=${plan.fps_limit}`);
    filters.push(`scale=${plan.width}:${plan.height}:flags=lanczos`, "setsar=1");
    if (plan.animation && plan.video_args.includes("gif")) {
      // A per-frame palette keeps memory bounded even for long recordings.
      filters.push(
        "split[pixels][colors];[colors]palettegen=stats_mode=single[pal];[pixels][pal]paletteuse=new=1:dither=bayer:bayer_scale=3",
      );
    }
    if ((source.kind === "image" || source.kind === "document") && !plan.video_args.includes("-frames:v")) {
      filters.push("tpad=stop_mode=clone:stop_duration=5", "fps=30", "trim=duration=5");
    }
    // Chroma subsampling would round odd-sized HEIC photos to even dimensions.
    const videoArgs =
      plan.video_args.includes("hvc1") && (plan.width % 2 || plan.height % 2)
        ? plan.video_args.map((arg) => (arg === "yuv420p" ? "yuv444p" : arg))
        : plan.video_args;
    args.push("-map", `0:${source.picture!.index}`, ...videoArgs, "-threads:v", "1", "-vf", filters.join(","));
  }
  if (pass) args.push("-pass", String(pass), "-passlogfile", join(dirname(file), "stats"));
  if (pass === 1) return [...args, "-an", "-f", "null", "-"];
  if (plan.audio_args.length) args.push("-map", `0:${source.sound!.index}`, ...plan.audio_args);
  return [...args, file];
}

async function encode(executable: string, args: string[], signal: AbortSignal, elapsed?: (ms: number) => void) {
  signal.throwIfAborted();
  const child = spawn(executable, args, { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
  const cancel = () => child.kill();
  signal.addEventListener("abort", cancel, { once: true });
  let errorText = "";
  child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
    errorText = (errorText + chunk).slice(-4096);
  });
  let partial = "";
  child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
    const lines = (partial + chunk).split("\n");
    partial = lines.pop()!;
    for (const line of lines) {
      const match = /^out_time_us=(\d+)/.exec(line);
      if (match) elapsed?.(Number(match[1]) / 1000);
    }
  });
  try {
    const code = await new Promise<number | null>((resolve, reject) => {
      child.once("error", reject);
      child.once("close", resolve);
    });
    signal.throwIfAborted();
    if (code !== 0) throw new Error(errorText.trim() || `FFmpeg stopped with code ${code}.`);
  } finally {
    signal.removeEventListener("abort", cancel);
  }
}

function traceResolution(plan: Plan): Plan {
  // Color tracing allocates several working buffers per pixel in WebAssembly.
  const scale = Math.min(1, 1536 / Math.max(plan.width, plan.height));
  return {
    ...plan,
    width: Math.max(1, Math.round(plan.width * scale)),
    height: Math.max(1, Math.round(plan.height * scale)),
  };
}

interface Page {
  input: Source;
  index: number;
  frame?: Frame;
}

async function renderPage(
  tools: Tools,
  planner: Planner,
  page: Page,
  options: Conversion,
  signal: AbortSignal,
  scratch: string,
  index: number,
  scale: number,
  onProgress?: (fraction: number) => void,
): Promise<Output> {
  const { format, maxBytes } = options;
  // Always stage with the canonical writer. Alternate suffixes only affect publication.
  const extension = format.id;
  const container = intermediate(extension);
  const file = join(scratch, `output-${index}.${container}`);
  let source = page.input;
  let decoded: string | undefined;
  if (source.reader) {
    // At most one decoded input page is needed at a time.
    const target = join(scratch, "source." + (source.reader === "webp" ? "apng" : "png"));
    const { width, height } = await imageTask(
      tools.assets,
      { task: "read", type: source.reader, path: source.path, target, page: page.index },
      signal,
    );
    decoded = target;
    source = { ...source, path: target, picture: { ...source.picture!, width, height } };
  }
  let plan = planner(source, options);
  if (source.codec === "ssa" && format.id === "ass") {
    // FFmpeg otherwise copies the legacy script header and styles verbatim.
    // Decode the timed cues through SubRip so the ASS writer generates v4+.
    decoded = join(scratch, "source.srt");
    const cues = { ...plan, subtitle_args: ["-c:s", "srt"] };
    await encode(tools.ffmpeg, argumentsFor(source, cues, decoded, 0), signal);
    source = { ...source, path: decoded, subtitle: { index: 0 } };
  }
  if (scale < 1) {
    plan = planner(source, { ...options, height: Math.max(1, Math.floor(plan.height * scale)) });
  }
  if (source.kind === "video" && format.kind === "image" && !plan.animation) {
    page.frame ??= await representativeFrame(tools.ffmpeg, source, signal);
  }
  const render = format.id === "svg" ? traceResolution(plan) : plan;
  const passes = maxBytes && format.kind === "video" ? ([1, 2] as const) : ([0] as const);
  for (const pass of passes) {
    await encode(tools.ffmpeg, argumentsFor(source, render, file, pass, page.frame), signal, (ms) => {
      if (source.durationMs) onProgress?.(((pass === 2 ? 1 : 0) + Math.min(ms / source.durationMs, 1)) / passes.length);
    });
  }
  let { size } = await stat(file);
  if (maxBytes && size > maxBytes && format.kind !== "image") {
    const adjusted = planner(source, options, size);
    if (adjusted.video_bps < plan.video_bps || adjusted.audio_bps < plan.audio_bps) {
      await unlink(file);
      await encode(tools.ffmpeg, argumentsFor(source, adjusted, file, format.kind === "video" ? 2 : 0), signal);
      size = (await stat(file)).size;
    }
  }
  if (decoded) await unlink(decoded);
  if (!size) throw new Error("The encoder returned an empty file.");
  // Even a timed video stream may yield only one frame. Some muxers then
  // silently write a still. Check the staged file before giving it a name.
  if (plan.animation && !encodingFor(options).encoder && (await inspect(tools, file, signal)).kind !== "video")
    throw new Error(`${formatTitle(options)} needs multiple frames. Choose PNG for a still picture.`);
  signal.throwIfAborted();
  if (container === extension || extension === "pdf") return { path: file, size };
  const finished = await wrapImage(tools.assets, file, extension, plan, signal);
  await unlink(file);
  return { path: finished, size: (await stat(finished)).size };
}

// Only publish a complete file that fits. Every attempt starts from the
// original pixels. A PDF is measured as one document, including its overhead.
async function stage(
  tools: Tools,
  planner: Planner,
  pages: Page[],
  options: Conversion,
  signal: AbortSignal,
  scratch: string,
  onProgress?: (fraction: number) => void,
): Promise<Output> {
  const { format, maxBytes } = options;
  const keepPages = format.id === "pdf" && !maxBytes && !options.width && !options.height && !options.reencode;
  let quality = options.quality;
  let scale = 1;
  for (let attempt = 0; ; attempt++) {
    signal.throwIfAborted();
    const images: Output[] = [];
    const parts: PdfPart[] = [];
    for (const [index, page] of pages.entries()) {
      // Copy an untouched PDF once, including all its pages. Rendering it
      // through JPEG would discard text and vector content.
      if (keepPages && page.input.reader === "pdf") {
        if (page.index === 0) parts.push({ type: "pdf", path: page.input.path });
        continue;
      }
      const output = await renderPage(
        tools,
        planner,
        page,
        { ...options, quality },
        signal,
        scratch,
        index,
        scale,
        (fraction) => onProgress?.((index + fraction) / pages.length),
      );
      images.push(output);
      if (format.id === "pdf") parts.push({ type: "jpg", path: output.path });
      if (pages.length > 1) onProgress?.((index + 1) / pages.length);
    }
    let finished: Output;
    if (format.id === "pdf") {
      const target = join(scratch, "document.pdf");
      await imageTask(tools.assets, { task: "pdf", parts, target }, signal);
      finished = { path: target, size: (await stat(target)).size, pageCount: pages.length };
      await Promise.all(images.map(({ path }) => unlink(path)));
    } else finished = images[0];
    signal.throwIfAborted();
    if (!maxBytes || finished.size <= maxBytes) return finished;
    if (format.kind !== "image" || attempt >= 7 || scale <= 0.001) {
      throw new Error(`Couldn’t fit ${formatTitle(options)} within ${bytes(maxBytes)}. Choose a larger limit.`);
    }
    await unlink(finished.path);
    const ratio = maxBytes / finished.size;
    if (!encodingFor(options).fixed_quality && quality > 60) {
      quality = Math.max(60, Math.floor(quality * Math.min(0.9, Math.sqrt(ratio))));
    } else {
      // Pixel count changes roughly with the square of the height.
      scale *= Math.min(0.9, Math.sqrt(ratio) * 0.94);
    }
  }
}

async function publishPages(pages: Output[], directory: string, name: string, extension: string): Promise<Output> {
  for (let i = 1; ; i++) {
    const folder = join(directory, `${name} (${extension.toUpperCase()})${i === 1 ? "" : " (" + i + ")"}`);
    try {
      await mkdir(folder);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") continue;
      throw error;
    }
    const saved: string[] = [];
    try {
      for (const [index, page] of pages.entries()) {
        const label = String(index + 1).padStart(String(pages.length).length, "0");
        saved.push(await publish(page.path, folder, `${name} - ${label}`, extension));
      }
      return {
        path: folder,
        size: pages.reduce((total, page) => total + page.size, 0),
        pageCount: pages.length,
        folder: true,
      };
    } catch (reason) {
      await Promise.allSettled(saved.map((path) => unlink(path)));
      await rmdir(folder).catch(() => {});
      throw reason;
    }
  }
}

async function renderLocal(
  tools: Tools,
  source: Source,
  options: Conversion,
  operation: Plan["operation"] | "duplicate",
  scratch: string,
  signal: AbortSignal,
  progress?: (fraction: number) => void,
  report: DownloadProgress = () => {},
): Promise<Output> {
  const target = join(scratch, "output." + options.format.id);
  if (operation === "duplicate") {
    // Stage an independent copy. Publishing a hard link to the original
    // would let an edit to either name change both files.
    await copyFile(source.path, target, constants.COPYFILE_EXCL);
  } else if (operation === "transcribe") {
    await transcript(tools, source, target, signal, report);
  } else if (operation === "archive") {
    await repackZip(source.path, target, signal);
  } else if (operation === "mesh") {
    await runWorker(tools.assets, "models", { path: source.path, target, type: options.format.id }, signal);
  } else {
    const input = source.kind === "markup" ? source.codec : source.reader === "pdf" ? "pdf" : "image";
    let path = source.path;
    if (input === "image" && (tools.ffmpeg || !nativeOcr(path))) {
      path = join(scratch, "ocr.png");
      if (source.reader === "svg") {
        await imageTask(tools.assets, { task: "read", type: "svg", path: source.path, target: path }, signal);
      } else {
        const { index, width, height } = source.picture!;
        const factor = Math.min(2, 4500 / Math.max(width, height), Math.max(1, 1400 / Math.max(width, height)));
        const dims = [width, height].map((value) => Math.max(1, Math.round(value * factor)));
        await encode(
          tools.ffmpeg,
          [
            "-hide_banner",
            "-nostdin",
            "-v",
            "error",
            "-xerror",
            "-n",
            ...localInput,
            "-i",
            source.path,
            "-map",
            "0:" + index,
            "-frames:v",
            "1",
            "-vf",
            "scale=" + dims.join(":") + ":flags=lanczos",
            "-threads:v",
            "1",
            path,
          ],
          signal,
        );
      }
    }
    await runWorker(tools.assets, "documents", { path, target, input, format: options.format.id }, signal, progress);
  }
  signal.throwIfAborted();
  const { size } = await stat(target);
  if (!size) throw new Error("The converter returned an empty file.");
  return { path: target, size };
}

export async function convert(
  tools: Tools,
  planner: Planner,
  selection: Source | Source[],
  options: Conversion,
  signal: AbortSignal,
  onProgress?: (fraction: number) => void,
  report?: DownloadProgress,
): Promise<Output> {
  signal.throwIfAborted();
  const sources = Array.isArray(selection) ? selection : [selection];
  if (outputCount(options.format, sources.length) !== 1)
    throw new Error("Choose one file or combine the selection into a PDF.");
  const source = sources[0];
  const operation = canReuseSource(source, options, sources.length) ? "duplicate" : planner(source, options).operation;
  for (const input of sources.slice(1)) planner(input, options);
  const directory = destination(source.path, options);
  const extension = outputExtension(options);
  const scratch = await mkdtemp(join(directory, ".opencut-")).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT" || error.code === "ENOTDIR")
      throw new Error("The output folder is missing. Choose another folder in Conversion Settings.");
    if (error.code === "EACCES" || error.code === "EPERM" || error.code === "EROFS")
      throw new Error("Cannot write to the output folder. Choose another folder in Conversion Settings.");
    if (error.code === "ENOSPC") throw new Error("There is no space left in the output folder.");
    throw error;
  });
  try {
    const name =
      operation === "archive" && /\.tar\.(gz|bz2|xz|zst)$/i.test(source.path)
        ? basename(source.path).replace(/\.tar\.[^.]+$/i, "")
        : basename(source.path, extname(source.path));
    if (operation !== "media") {
      const output = await renderLocal(tools, source, options, operation, scratch, signal, onProgress, report);
      signal.throwIfAborted();
      return { ...output, path: await publish(output.path, directory, name, extension) };
    }
    const pages = sources.flatMap((input) =>
      Array.from({ length: input.pages?.length ?? 1 }, (_, index) => ({ input, index })),
    );
    const documents = outputCount(options.format, pages.length) === 1 ? [pages] : pages.map((page) => [page]);
    const staged: Output[] = [];
    for (const [index, document] of documents.entries()) {
      // Distinct paths are needed when one PDF produces several page files.
      const work = documents.length > 1 ? join(scratch, String(index)) : scratch;
      if (work !== scratch) await mkdir(work);
      staged.push(
        await stage(tools, planner, document, options, signal, work, (fraction) =>
          onProgress?.((index + fraction) / documents.length),
        ),
      );
      if (documents.length > 1) onProgress?.((index + 1) / documents.length);
    }
    signal.throwIfAborted();
    if (staged.length > 1) return await publishPages(staged, directory, name, extension);
    return { ...staged[0], path: await publish(staged[0].path, directory, name, extension) };
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}
