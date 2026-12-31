import { availableParallelism } from "node:os";
import { basename, extname, normalize } from "node:path";
import { convert, extractText, type ExtractedText, type Output } from "./encode.ts";
import { encodingFor, formatTitle, outputCount, type Conversion, type Source } from "./formats.ts";
import { canReuseSource, type Engine, type Planner } from "./plan.ts";
import { livePairs, inspectMotion, wantsMotion } from "./live.ts";
import { inspect, type Tools } from "./probe.ts";

export interface Progress {
  title: string;
  detail: string;
}

export interface Failure {
  source: string;
  output?: never;
  skipped?: never;
  error: string;
}
export type Result =
  | { source: string; output: Output; inputs?: string[]; error?: never; skipped?: never }
  | (ExtractedText & { output?: never; error?: never; skipped?: never })
  | { source: string; skipped: true; output?: never; error?: never }
  | Failure;

export function convertedSources(results: Result[]) {
  return new Set(
    results.flatMap((result) => {
      if (result.output) return result.inputs ?? [result.source];
      return "text" in result ? [result.source] : [];
    }),
  );
}

export function alreadyMatches(source: Source, options: Conversion) {
  return (
    !source.temporary &&
    canReuseSource(source, options) &&
    (!options.suffix || options.suffix === extname(source.path).slice(1).toLowerCase())
  );
}

export interface Batch {
  sources: Source[];
  rejected: Failure[];
}

export function selectionError(batch: Batch, engine: Engine, options: Conversion) {
  const failed = batch.rejected[0];
  if (failed) return `${basename(failed.source)} — ${failed.error}`;
  if (!batch.sources.length) return "Choose a file to convert.";
  for (const file of batch.sources) {
    const target = options.format;
    if (canReuseSource(file, options, batch.sources.length) || engine.supports(file, options)) continue;
    if ((target.kind === "audio" || (target.id === "txt" && file.kind === "video")) && !file.sound)
      return `${basename(file.path)} has no audio.`;
    const label = target.setting ? `${formatTitle(options)} (${encodingFor(options).label})` : formatTitle(options);
    return `${label} is unavailable for ${basename(file.path)}. Choose another format or encoding.`;
  }
}

export function batchSize(batch: Batch) {
  return batch.sources.length + batch.rejected.length;
}

export function remaining(batch: Batch, results: Result[]): Batch {
  const saved = convertedSources(results);
  for (const result of results) if (result.skipped) saved.add(result.source);
  return { sources: batch.sources.filter((source) => !saved.has(source.path)), rejected: batch.rejected };
}

export function pathKey(path: string) {
  return process.platform === "win32" ? normalize(path).toLowerCase() : path;
}

export function uniquePaths(paths: string[]) {
  return [...new Map(paths.map((path) => [pathKey(path), path])).values()];
}

export function removeFile(batch: Batch, path: string): Batch {
  return {
    sources: batch.sources.filter((file) => file.path !== path),
    rejected: batch.rejected.filter((file) => file.source !== path),
  };
}

export function message(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

// Work can finish out of order. Always present results in selection order.
async function processFiles<T, R>(
  files: T[],
  limit: number,
  signal: AbortSignal,
  processFile: (file: T, index: number) => Promise<R>,
) {
  const results: R[] = [];
  let next = 0;
  async function worker() {
    while (!signal.aborted && next < files.length) {
      const index = next++;
      results[index] = await processFile(files[index], index);
    }
  }
  const workers = Math.min(files.length, limit, Math.max(1, Math.floor(availableParallelism() / 2)));
  await Promise.all(Array.from({ length: workers }, worker));
  return results;
}

export async function inspectFiles(
  tools: Tools,
  paths: string[],
  signal: AbortSignal,
  progress: (status: Progress) => void,
  options?: Conversion,
): Promise<Batch> {
  const files = uniquePaths(paths);
  const pairs = livePairs(files);
  const selected = new Set(files.map(pathKey));
  const movies = new Map<string, Promise<Source>>();
  function movie(path: string) {
    let source = movies.get(path);
    if (!source) {
      source = inspect(tools, path, signal);
      movies.set(path, source);
    }
    return source;
  }
  if (files.length) {
    progress({
      title: `Reading ${files.length === 1 ? "file" : files.length + " files"}…`,
      detail: basename(files[0]),
    });
  }
  let completed = 0;
  let lastUpdate = Date.now();
  const items = await processFiles(files, 6, signal, async (path) => {
    try {
      const pair = pairs.get(path);
      if (pair && pair.movie === path) return await movie(path);
      if (pair ? options : wantsMotion(options)) {
        const motion = await inspectMotion(path, pair, movie, signal);
        if (motion && (pair || !selected.has(pathKey(motion.motionPath!)))) return motion;
      }
      return await inspect(tools, path, signal);
    } catch (error) {
      return { source: path, error: message(error) };
    } finally {
      completed++;
      if (!signal.aborted && Date.now() - lastUpdate >= 100 && completed < files.length) {
        lastUpdate = Date.now();
        progress({ title: `Reading files · ${completed} of ${files.length}`, detail: basename(path) });
      }
    }
  });
  signal.throwIfAborted();
  const sources: Source[] = [];
  const rejected: Failure[] = [];
  for (const item of items) {
    if ("path" in item) sources.push(item);
    else rejected.push(item);
  }
  return { sources, rejected };
}

function conversionLimit(sources: Source[]) {
  // Avoid running several large decoders at once. Equal stems need ordered
  // publication so the first selected file gets the unnumbered name.
  const names = new Set<string>();
  let largest = 1;
  for (const { kind, path, picture } of sources) {
    if (kind !== "image" || !picture) return 1;
    const name = basename(path, extname(path))
      .toLowerCase()
      .replace(/( \(\d+\))+$/, "");
    if (names.has(name)) return 1;
    names.add(name);
    largest = Math.max(largest, picture.width * picture.height);
  }
  return Math.max(1, Math.min(4, Math.floor(32_000_000 / largest)));
}

export async function convertFiles(
  tools: Tools,
  planner: Planner,
  batch: Batch,
  options: Conversion,
  signal: AbortSignal,
  progress: (status: Progress) => void,
): Promise<Result[]> {
  type Task = { sources: Source[]; inputs?: string[] };
  const tasks: Task[] = [];
  const settled: Result[] = [];
  // Group first. An existing PDF is a set of pages in a combined document,
  // even when that file on its own would need no changes.
  if (outputCount(options.format, batch.sources.length) < batch.sources.length) {
    tasks.push({ sources: batch.sources });
  } else {
    const photos = new Map(
      batch.sources.flatMap((source) => (source.motionPath ? [[source.motionPath, source] as const] : [])),
    );
    const paired = new Set<string>();
    const selected = new Set(batch.sources.map((file) => file.path));
    for (const source of batch.sources) {
      if (source.motionPath || photos.has(source.path)) {
        const photo = source.motionPath ? source : photos.get(source.path)!;
        const path = photo.motionPath!;
        if (paired.has(path)) continue;
        paired.add(path);
        const inputs = selected.has(path) ? [photo.path, path] : [photo.path];
        tasks.push({ sources: [{ ...photo, path }], inputs });
      } else if (alreadyMatches(source, options)) settled.push({ source: source.path, skipped: true });
      else tasks.push({ sources: [source] });
    }
  }
  const serial =
    options.format.kind !== "image" ||
    ["svg", "pdf"].includes(options.format.id) ||
    tasks.some(({ sources }) => sources[0].reader === "pdf");
  const limit = serial ? 1 : conversionLimit(tasks.map(({ sources }) => sources[0]));
  let completed = 0;
  let lastUpdate = 0;
  const results = await processFiles(tasks, limit, signal, async ({ sources, inputs }): Promise<Result | undefined> => {
    const source = inputs?.[0] ?? sources[0].path;
    const title =
      sources.length > 1
        ? `Creating PDF from ${sources.length} files`
        : `Converting ${completed + 1} of ${tasks.length} to ${formatTitle(options)}`;
    const name = basename(source);
    if (limit === 1 || Date.now() - lastUpdate >= 100) {
      lastUpdate = Date.now();
      progress({ title, detail: name });
    }
    try {
      const onProgress = (fraction: number) => {
        if (limit === 1) progress({ title, detail: `${name} · ${Math.floor(fraction * 100)}%` });
      };
      const report = (detail: string) => progress({ title, detail });
      if (options.format.id === "txt")
        return await extractText(tools, planner, sources[0], options, signal, onProgress, report);
      const output = await convert(tools, planner, sources, options, signal, onProgress, report);
      return { source, output, inputs: inputs ?? sources.map(({ path }) => path) };
    } catch (error) {
      if (!signal.aborted) return { source, error: message(error) };
    } finally {
      completed++;
    }
  });
  const order = new Map(batch.sources.map(({ path }, index) => [path, index]));
  return [...results.filter((result) => result !== undefined), ...settled]
    .sort((a, b) => order.get(a.source)! - order.get(b.source)!)
    .concat(batch.rejected);
}
