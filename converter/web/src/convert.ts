// Running a plan: the media backend writes pixels and sound, the page's own
// converters write text, 3D models, traced SVG and assembled PDF. The same
// steps as the Raycast extension's encode.ts, with Blobs instead of files.
import type { Plan, Settings, createCatalog } from "../../host/engine.ts";
import { encodingFor } from "../../host/engine.ts";
import { job as mediaJob, video, type Job } from "./backend.ts";
import { representativeFrame, type Frame } from "./frame.ts";
import type { Source, Tools } from "./inspect.ts";
import { formatTitle, bytes, outputCount, pageName } from "./names.ts";
import type { ModelFormat, TextFormat, TextSource } from "./operations/index.ts";

export type Catalog = ReturnType<typeof createCatalog>;

export interface Converter extends Tools {
  catalog: Catalog;
}

export interface Output {
  name: string;
  blob: Blob;
}

export interface Run {
  signal: AbortSignal;
  /** Fraction done, from 0 to 1. */
  progress?: (fraction: number) => void;
}

interface Page {
  source: Source;
  index: number;
  frame?: Frame;
}

function plan(converter: Converter, source: Source, settings: Settings, measured = 0): Plan {
  if (!converter.catalog.supports(source, settings)) {
    const label = settings.format.setting ? ` (${encodingFor(settings).label})` : "";
    throw new Error(`${formatTitle(settings.format.id)}${label} is unavailable for this file in this browser.`);
  }
  return converter.catalog.plan(source, settings, measured);
}

/** One input's outputs: one file, or one per page of a document written as pictures. */
export async function convertFile(
  converter: Converter,
  source: Source,
  settings: Settings,
  run: Run,
  companions: File[] = [],
): Promise<Output[]> {
  const { format } = settings;
  const { operation } = plan(converter, source, settings);
  const named = (blob: Blob, base = source.base) => ({ name: `${base}.${format.id}`, blob: nonEmpty(blob) });
  switch (operation) {
    case "text":
      return [named(await text(converter, source, settings, run))];
    case "mesh":
      // The model first, then the files it may refer to by name.
      return [named(await converter.operations.mesh([source.file, ...companions], format.id as ModelFormat, run.signal))];
    case "media": {
      const pages: Page[] = Array.from({ length: source.pages?.length ?? 1 }, (_, index) => ({ source, index }));
      const documents = outputCount(format, pages.length) === 1 ? [pages] : pages.map((page) => [page]);
      const outputs: Output[] = [];
      for (const [index, document] of documents.entries()) {
        const progress = (fraction: number) => run.progress?.((index + fraction) / documents.length);
        const blob = await stage(converter, document, settings, { ...run, progress });
        outputs.push(named(blob, pageName(source.base, index, documents.length)));
      }
      return outputs;
    }
    default:
      throw new Error("This browser cannot run that conversion.");
  }
}

/** Several inputs as one PDF, in the order given. */
export async function combine(converter: Converter, sources: Source[], settings: Settings, run: Run): Promise<Output> {
  for (const source of sources) plan(converter, source, settings);
  const pages = sources.flatMap((source) =>
    Array.from({ length: source.pages?.length ?? 1 }, (_, index): Page => ({ source, index })),
  );
  return { name: `${sources[0]!.base}.${settings.format.id}`, blob: nonEmpty(await stage(converter, pages, settings, run)) };
}

function nonEmpty(blob: Blob) {
  if (!blob.size) throw new Error("The converter returned an empty file.");
  return blob;
}

async function text({ backend, operations }: Converter, source: Source, settings: Settings, run: Run) {
  const from: TextSource = source.kind === "markup" ? (source.reader as "md" | "html") : source.reader === "pdf" ? "pdf" : "image";
  let input: Blob = source.file;
  if (from === "image") {
    // Recognition reads PNG pixels, scaled to a size it reads well.
    if (source.pixels) input = source.pixels;
    else {
      const { index, width, height } = source.picture!;
      const factor = Math.min(2, 4500 / Math.max(width, height), Math.max(1, 1400 / Math.max(width, height)));
      const [w, h] = [width, height].map((value) => Math.max(1, Math.round(value * factor)));
      const picture = video({ codec: "png", still: true, stream: index, width: w, height: h });
      input = await backend.encode(source.file, mediaJob({ container: "png", video: picture }), { signal: run.signal });
    }
  }
  return operations.text(input, from, settings.format.id as TextFormat, source.base, run);
}

// A still from a movie is the chosen frame, by number or by its time.
function at(job: Job, frame?: Frame): Job {
  if (!frame || !job.video) return job;
  const pick = "index" in frame ? { frame: frame.index } : { seek_ms: Math.round(frame.seconds * 1000) };
  return { ...job, video: { ...job.video, ...pick } };
}

// Color tracing allocates several working buffers per pixel.
function traceResolution(job: Job): Job {
  const { width, height } = job.video!;
  const scale = Math.min(1, 1536 / Math.max(width, height));
  return { ...job, video: { ...job.video!, width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) } };
}

async function renderPage(converter: Converter, page: Page, settings: Settings, scale: number, run: Run): Promise<Blob> {
  const { backend, operations } = converter;
  const { format, maxBytes } = settings;
  const { signal } = run;
  let source = page.source;
  let input: Blob = source.file;
  if (source.reader === "pdf") {
    const { png, width, height } = await operations.render(source.file, "pdf", page.index, signal);
    input = png;
    source = { ...source, picture: { ...source.picture!, width, height } };
  } else if (source.pixels) input = source.pixels;
  let planned = plan(converter, source, settings);
  if (scale < 1) planned = plan(converter, source, { ...settings, height: Math.max(1, Math.floor(planned.height * scale)) });
  if (source.kind === "video" && format.kind === "image" && !planned.animation)
    page.frame ??= await representativeFrame(backend, source, signal);
  const job = at(format.id === "svg" ? traceResolution(planned.job!) : planned.job!, page.frame);
  // Keep the soundtrack and the clip's full length; refit only the rates.
  const refine =
    maxBytes && format.kind !== "image"
      ? (measured: number) => {
          const adjusted = plan(converter, source, settings, measured);
          return adjusted.video_bps < planned.video_bps || adjusted.audio_bps < planned.audio_bps ? adjusted.job! : undefined;
        }
      : undefined;
  const blob = await backend.encode(input, job, { signal, refine, progress: run.progress });
  signal.throwIfAborted();
  if (format.id !== "svg") return blob;
  return operations.trace(blob, { width: planned.width, height: planned.height }, signal);
}

// Only a whole file that fits is kept. Every attempt starts from the
// original pixels. A PDF is measured as one document, with its overhead.
async function stage(converter: Converter, pages: Page[], settings: Settings, run: Run): Promise<Blob> {
  const { format, maxBytes } = settings;
  const { signal } = run;
  const keepPages = format.id === "pdf" && !maxBytes && !settings.width && !settings.height;
  let quality = settings.quality;
  let scale = 1;
  for (let attempt = 0; ; attempt++) {
    signal.throwIfAborted();
    const parts: { type: "pdf" | "jpeg"; data: Blob }[] = [];
    let single: Blob | undefined;
    for (const [index, page] of pages.entries()) {
      // An untouched PDF is copied whole: JPEG pages would lose its text and vectors.
      if (keepPages && page.source.reader === "pdf") {
        if (page.index === 0) parts.push({ type: "pdf", data: page.source.file });
        continue;
      }
      const progress = (fraction: number) => run.progress?.((index + fraction) / pages.length);
      single = await renderPage(converter, page, { ...settings, quality }, scale, { signal, progress });
      if (format.id === "pdf") parts.push({ type: "jpeg", data: single });
    }
    const finished = format.id === "pdf" ? await converter.operations.assemble(parts, signal) : single!;
    signal.throwIfAborted();
    if (!maxBytes || finished.size <= maxBytes) return finished;
    if (format.kind !== "image" || attempt >= 7 || scale <= 0.001)
      throw new Error(`Couldn’t fit ${formatTitle(format.id)} within ${bytes(maxBytes)}. Choose a larger limit.`);
    const ratio = maxBytes / finished.size;
    if (!encodingFor(settings).fixed_quality && quality > 60) {
      quality = Math.max(60, Math.floor(quality * Math.min(0.9, Math.sqrt(ratio))));
    } else {
      // Pixel count changes roughly with the square of the height.
      scale *= Math.min(0.9, Math.sqrt(ratio) * 0.94);
    }
  }
}
