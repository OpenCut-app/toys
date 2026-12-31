import {
  outputCount,
  outputExtension,
  outputNames,
  remember,
  settingsFor,
  type Conversion,
  type Format,
  type History,
  type Source,
} from "./formats.ts";
import type { Engine } from "./plan.ts";
import { groupFor, hintFor } from "./defaults.ts";
import { examples, rank } from "./preference.ts";
import { livePairs, liveHint } from "./live.ts";
import { forUpload, withLimits, type Requirements } from "./requirements.ts";

export interface Checked {
  paths: string[];
  files: Source[];
  engine: Engine;
}

export interface Job {
  paths: string[];
  /** Inputs that came from a clipboard image rather than a file on disk. */
  pasted: ReadonlySet<string>;
  options: Conversion;
  explicit: boolean;
  batch: boolean;
  requirements?: Requirements;
}

export type Settings = Record<string, Conversion | undefined>;

// The form only needs names. Once a submission has read the streams, narrow
// the same menu to outputs supported by every input and the installed codecs.
export function selectionFor(
  paths: string[],
  engine: Engine,
  history: History = {},
  files?: Source[],
  requirements?: Requirements,
  pasted: ReadonlySet<string> = new Set(),
) {
  const pairs = livePairs(paths);
  const sources = new Map(files?.map((file) => [file.path, file]));
  const hints = paths.flatMap((path) => {
    const pair = pairs.get(path);
    if (pair) return pair.photo === path ? [liveHint] : [];
    const hint = hintFor(path, engine.catalog, pasted.has(path));
    const source = sources.get(path);
    if (source && hint.family === "file") hint.family = source.kind;
    return [hint];
  });
  const kinds = new Set(hints.flatMap(({ family }) => (family === "file" ? [] : [family])));
  let available: Format[];
  if (!paths.length) available = [];
  else if (files) {
    available = paths.every((path) => sources.has(path)) ? [...engine.outputs(...files).values()] : [];
  } else {
    available = engine.suggestions(kinds);
    // GIFs, named animations and camera photos with a possible Live Photo
    // companion can have motion. The stream check on submit is authoritative.
    const pictures = hints.filter((hint) => hint.family === "image");
    if (
      pictures.length &&
      pictures.every(
        (hint) =>
          groupFor(hint) === "animation" || (hint.cue === "camera" && ["heic", "heif", "jpg"].includes(hint.from)),
      )
    ) {
      kinds.delete("image");
      kinds.add("video");
      for (const format of engine.suggestions(kinds))
        if (format.motion && !available.some((item) => item.id === format.id)) available.push(format);
    }
  }
  if (pairs.size) available = available.filter((f) => (f.kind === "video" || f.motion) && f.id !== "mov");
  const ranked = rank(available, hints, history, hints.length > 1);
  const allowed = requirements && forUpload(ranked, paths, requirements);
  return {
    paths,
    pasted,
    count: hints.length,
    formats: allowed ? [...new Map(allowed.map(({ format }) => [format.id, format])).values()] : ranked,
    allowed,
    requirements,
  };
}

export function destinationsFor(selection: ReturnType<typeof selectionFor>, choice?: string) {
  return selection.allowed ?? selection.formats.flatMap((format) => outputNames(format, choice));
}

export function makeJob(
  selection: ReturnType<typeof selectionFor>,
  history: History,
  choice?: string,
  settings: Settings = {},
): Job | undefined {
  const { paths, pasted, count, requirements } = selection;
  // A requested format must work for the whole selection. Never substitute
  // a suggestion for an explicit shortcut or run just the compatible files.
  const destinations = destinationsFor(selection, choice);
  const selected = choice ? destinations.find((item) => outputExtension(item) === choice) : destinations[0];
  if (!selected) return;
  const { format } = selected;
  const initial = settings[format.id] ?? settingsFor(format, history);
  const suffix = selected.suffix ?? (initial.suffix === format.id ? initial.suffix : undefined);
  const encoding =
    selected.encoding ??
    (requirements && !format.encodings.some((e) => e.codec === initial.encoding)
      ? format.encodings[0].codec
      : initial.encoding);
  let options = withLimits({ ...initial, format, suffix, encoding }, requirements);
  if (options.copy && outputCount(format, count) > 1) options = { ...options, copy: false };
  return { paths, pasted, options, explicit: Boolean(choice), batch: count > 1, requirements };
}

// With remembering off, a job still keeps its format's settings, but the
// choice itself is not recorded and the ranking never sees it.
export function learn(
  history: History,
  job: Job,
  saved: Set<string>,
  catalog: Format[],
  now = Date.now(),
  remembering = true,
): History {
  // A website's format restrictions say little about personal preference.
  if (job.requirements) return history;
  const done = job.paths.filter((path) => saved.has(path));
  if (!done.length) return history;
  const picked = remembering ? examples(done, catalog, job.batch, job.explicit, now, job.pasted) : [];
  const next = remember(history, job.options, picked);
  if (remembering) return next;
  const { id } = job.options.format;
  return { ...next, [id]: { ...next[id]!, count: history[id]?.count ?? 0 } };
}
