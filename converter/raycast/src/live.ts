import { basename, extname } from "node:path";
import { lstat, open } from "node:fs/promises";
import type { Hint } from "./defaults.ts";
import type { Conversion, Source } from "./formats.ts";

export const liveHint: Hint = { family: "video", cue: "live", from: "live" };
export type LivePair = { photo: string; movie: string };
const photoName = /\.(heic|heif|jpe?g)$/i;

// Only a unique companion in the same folder can be a pair. This first
// pass runs in the form, so use names alone and leave disk I/O to submit.
export function livePairs(paths: readonly string[]) {
  const stems = new Map<string, { photos: string[]; movies: string[] }>();
  const pairs = new Map<string, LivePair>();
  for (const path of paths) {
    const ext = extname(path);
    if (!photoName.test(ext) && !/^\.mov$/i.test(ext)) continue;
    const stem = path.slice(0, -ext.length);
    const key = process.platform === "win32" ? stem.toLowerCase() : stem;
    const files = stems.get(key) ?? { photos: [], movies: [] };
    if (photoName.test(ext)) files.photos.push(path);
    else files.movies.push(path);
    stems.set(key, files);
  }
  for (const { photos, movies } of stems.values()) {
    if (photos.length !== 1 || movies.length !== 1) continue;
    const pair = { photo: photos[0], movie: movies[0] };
    // A JPEG and a movie exported as e.g. "presentation" are often independent.
    if (!/\.hei[cf]$/i.test(pair.photo) && !/^IMG[_ -]E?\d+/i.test(basename(pair.photo))) continue;
    pairs.set(pair.photo, pair);
    pairs.set(pair.movie, pair);
  }
  return pairs;
}

export function wantsMotion(options?: Conversion) {
  return options && (options.format.kind === "video" || options.format.id === "gif" || options.format.id === "apng");
}

async function photoHeader(path: string) {
  if (!(await lstat(path)).isFile()) throw new Error("Choose a local Live Photo.");
  const file = await open(path, "r");
  try {
    const { buffer, bytesRead } = await file.read(Buffer.alloc(1024 * 1024), 0, 1024 * 1024, 0);
    return buffer.toString("latin1", 0, bytesRead).toLowerCase();
  } finally {
    await file.close();
  }
}

const identifier = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

// A selected pair can survive a metadata-stripping export. Never use an
// unselected movie based on the filename alone. Apple's asset UUID must
// occur in both files for that shortcut.
export async function inspectMotion(
  photo: string,
  selected: LivePair | undefined,
  readMovie: (path: string) => Promise<Source>,
  signal: AbortSignal,
): Promise<Source | undefined> {
  if (!photoName.test(photo)) return;
  if (selected) {
    const movie = await readMovie(selected.movie);
    if (movie.kind !== "video") throw new Error("The Live Photo has no playable video.");
    const header = await photoHeader(photo);
    if (
      movie.contentId &&
      identifier.test(movie.contentId) &&
      header.includes("apple ios") &&
      !header.includes(movie.contentId.toLowerCase())
    )
      throw new Error("These Live Photo files don't match. Choose the photo or the movie separately.");
    return { ...movie, path: photo, motionPath: movie.path };
  }
  const stem = photo.slice(0, -extname(photo).length);
  for (const ext of [".MOV", ".mov"]) {
    const path = stem + ext;
    try {
      if (!(await lstat(path)).isFile()) continue;
      const movie = await readMovie(path);
      if (
        movie.kind === "video" &&
        movie.contentId &&
        identifier.test(movie.contentId) &&
        (await photoHeader(photo)).includes(movie.contentId.toLowerCase())
      )
        return { ...movie, path: photo, motionPath: movie.path };
    } catch {
      signal.throwIfAborted();
      // A missing/unreadable companion is normal for a standalone photo.
    }
  }
}
