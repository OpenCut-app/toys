import { liveHint, livePairs } from "./live.ts";
import type { Format, History } from "./formats.ts";
import { cues, defaultsFor, groupFor, hintFor, type Hint } from "./defaults.ts";

export interface Example extends Hint {
  batch: boolean;
  manual: boolean;
  at: number;
}

export function validExample(value: Example) {
  return (
    value &&
    typeof value.from === "string" &&
    /^[a-z0-9]{0,12}$/.test(value.from) &&
    ["image", "video", "audio", "subtitle", "document", "markup", "archive", "model", "file"].includes(value.family) &&
    cues.includes(value.cue) &&
    typeof value.batch === "boolean" &&
    typeof value.manual === "boolean" &&
    Number.isFinite(value.at) &&
    value.at > 0
  );
}

// Learn one example per input pattern and output per command. A batch of
// 150 photos represents one decision, even if some files were skipped.
export function examples(
  paths: string[],
  catalog: Format[],
  batch: boolean,
  manual: boolean,
  at: number,
  pasted: ReadonlySet<string> = new Set(),
) {
  const distinct = new Map<string, Example>();
  const pairs = livePairs(paths);
  for (const path of paths) {
    const hint = pairs.has(path) ? liveHint : hintFor(path, catalog, pasted.has(path));
    const key = [hint.family, hint.from, hint.cue, batch].join("/");
    distinct.set(key, { ...hint, batch, manual, at });
  }
  return [...distinct.values()];
}

// Past choices are one input to the ranking. Forgetting them leaves the
// built-in signals and each format's own settings (quality, folder, codec).
export function forget(history: History): History {
  return Object.fromEntries(
    Object.entries(history).map(([id, entry]) => [id, entry && { ...entry, count: 0, recent: [] }]),
  );
}

export function remembers(history: History) {
  return Object.values(history).some((entry) => entry && (entry.count > 0 || entry.recent?.length));
}

const day = 86_400_000;

function learnedScore(entry: NonNullable<History[string]>, input: Hint, batch: boolean, latest: number, now: number) {
  let manual = 0;
  let accepted = 0;
  let lastChoice = 0;
  let related = 0;
  for (const past of entry.recent ?? []) {
    if (groupFor(past) !== groupFor(input)) continue;
    const sameSource = past.from === input.from;
    const sameCue = past.cue === input.cue;
    if (!sameSource && (!sameCue || input.cue === "plain")) continue;
    const age = Math.max(0, now - past.at) / day;
    const weight = (past.batch === batch ? 1 : 0.55) * Math.pow(0.5, age / 45);
    // Related choices can move alternatives up the menu. A habit of taking
    // audio from movies should never make a silent recording default to MP3.
    if (!sameSource || !sameCue) {
      if (past.manual) related += weight * (sameSource ? 0.25 : 0.15);
      continue;
    }
    if (past.manual) {
      manual += weight;
      if (past.at === latest && past.batch === batch) lastChoice = 2.2 * Math.pow(0.5, age / 14);
    } else accepted += weight;
  }
  // Accepting a preselection is weak evidence. Bound its influence so
  // repeatedly showing the same default cannot drown out a correction.
  return (
    lastChoice + Math.min(related, 0.7) + 2.4 * Math.log1p(3 * Math.min(manual, 3)) + 0.65 * (1 - Math.exp(-accepted))
  );
}

export function rank(formats: Format[], inputs: Hint[], history: History, batch: boolean, now = Date.now()) {
  if (!inputs.length) return [];
  const unique = [...new Map(inputs.map((input) => [[input.family, input.from, input.cue].join("/"), input])).values()];
  const { family, order, same } = defaultsFor(unique);
  // Score only eligible destinations. If e.g. a silent clip loses MP3, its
  // best remaining choice gets the same prior as any other first choice.
  const available = new Set(formats.map(({ id }) => id));
  const ordered = order.filter((id) => available.delete(id));
  ordered.push(...[...available].sort());
  const scores = new Map(ordered.map((id, i) => [id, 2.5 / Math.pow(i + 1, 0.8)]));
  for (const input of unique) {
    let latest = 0;
    for (const target of formats) {
      if (target.id === same) continue;
      for (const past of history[target.id]?.recent ?? []) {
        if (
          past.manual &&
          past.family === input.family &&
          past.from === input.from &&
          past.cue === input.cue &&
          past.batch === batch
        )
          latest = Math.max(latest, past.at);
      }
    }
    for (const target of formats) {
      // Resizing or compressing an MP4 is real work, but it doesn't imply
      // the next unmodified MP4 should default to a no-op.
      if (target.id === same) continue;
      const entry = history[target.id];
      if (!entry) continue;
      let boost = 0;
      if (entry.recent?.length) boost = learnedScore(entry, input, batch, latest, now);
      else if (input.cue === "plain" && target.kind === family && input.from !== target.id) {
        // Preferences from before source-specific history was available.
        boost = Math.min(1.6, 1.3 * Math.log2(1 + entry.count));
      }
      scores.set(target.id, scores.get(target.id)! + boost / unique.length);
    }
  }
  return [...formats].sort((a, b) => scores.get(b.id)! - scores.get(a.id)! || a.id.localeCompare(b.id));
}
