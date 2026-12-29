// What the page calls things: format titles, groups, file names and sizes.
// Pure, so the tests run it in Node.
import type { Format, Kind } from "../../host/engine.ts";

const titles: Record<string, string> = {
  md: "Markdown",
  txt: "Text",
  webp: "WebP",
  webm: "WebM",
  ogg: "Ogg",
  opus: "Opus",
  wv: "WavPack",
  jxl: "JPEG XL",
  jp2: "JPEG 2000",
};

export function formatTitle(id: string) {
  return titles[id] ?? id.toUpperCase();
}

/** A few words to find a format by, beyond its name. */
const terms: Record<string, string> = {
  txt: "plain text ocr extract recognize",
  docx: "microsoft word document",
  html: "web page",
  md: "markdown",
  glb: "gltf binary 3d model",
  obj: "wavefront mesh",
  stl: "3d print",
  fbx: "autodesk model",
  usdz: "apple ar",
  jpg: "jpeg photo",
  png: "portable network graphics",
  avif: "av1 image",
  gif: "animated loop",
  mp4: "mpeg-4 video",
  mov: "quicktime movie",
  mkv: "matroska",
  wav: "waveform pcm",
  m4a: "mpeg-4 audio apple",
  flac: "lossless",
  aac: "advanced audio coding",
  ogg: "vorbis",
  svg: "vector trace scalable",
  pdf: "portable document",
};

export function keywords(format: Format) {
  return [
    format.id,
    formatTitle(format.id),
    format.kind,
    ...format.aliases,
    ...format.suffixes.map((s) => s.name),
    ...format.encodings.flatMap((e) => [e.label, ...e.names]),
    terms[format.id] ?? "",
  ]
    .join(" ")
    .toLowerCase();
}

export const groups: { kind: Format["kind"]; title: string }[] = [
  { kind: "image", title: "Images" },
  { kind: "video", title: "Video" },
  { kind: "audio", title: "Audio" },
  { kind: "subtitle", title: "Subtitles" },
  { kind: "document", title: "Documents" },
  { kind: "model", title: "3D models" },
  { kind: "archive", title: "Archives" },
];

/** Formats by group, in the catalog's order, keeping only groups with members. */
export function grouped(formats: Format[], query = "") {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const matches = formats.filter((format) => words.every((word) => keywords(format).includes(word)));
  return groups
    .map((group) => ({ ...group, formats: matches.filter((format) => format.kind === group.kind) }))
    .filter((group) => group.formats.length);
}

const models = ["glb", "gltf", "obj", "stl", "fbx", "usdz"];

export interface Hint {
  kind?: Kind;
  /** How the page reads it: the host's own reader, not the media backend. */
  reader?: "md" | "html" | "pdf" | "svg";
}

/** What a file's name alone says about it; the rest is up to the backend. */
export function hintFor(name: string): Hint {
  const extension = extensionOf(name);
  if (extension === "md" || extension === "markdown") return { kind: "markup", reader: "md" };
  if (extension === "html" || extension === "htm") return { kind: "markup", reader: "html" };
  if (extension === "pdf") return { kind: "document", reader: "pdf" };
  if (extension === "svg") return { kind: "image", reader: "svg" };
  if (models.includes(extension)) return { kind: "model" };
  return {};
}

export function extensionOf(name: string) {
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
}

export function baseName(name: string) {
  const dot = name.lastIndexOf(".");
  return (dot > 0 ? name.slice(0, dot) : name) || "file";
}

/** One PDF from several inputs, otherwise one output per input. */
export function outputCount(format: Pick<Format, "id">, inputs: number) {
  return format.id === "pdf" && inputs > 1 ? 1 : inputs;
}

/** A page of a document, numbered to sort in order. */
export function pageName(base: string, index: number, count: number) {
  return count > 1 ? `${base} - ${String(index + 1).padStart(String(count).length, "0")}` : base;
}

/** A name not yet taken, the way a desktop names a second copy. */
export function uniqueName(name: string, taken: Set<string>) {
  const base = baseName(name);
  const extension = name.slice(base.length);
  let candidate = name;
  for (let index = 2; taken.has(candidate.toLowerCase()); index++)
    candidate = `${base} (${index})${extension}`;
  taken.add(candidate.toLowerCase());
  return candidate;
}

export function bytes(size: number) {
  if (size < 1000) return `${size} B`;
  if (size < 1e6) return `${Number((size / 1000).toFixed(1))} KB`;
  if (size < 1e9) return `${Number((size / 1e6).toFixed(2))} MB`;
  return `${Number((size / 1e9).toFixed(2))} GB`;
}

/** A size such as "10 MB", "500kb" or "1.5 GB", in bytes. */
export function parseLimit(value: string) {
  const match = /^(\d+(?:\.\d+)?)\s*(kb|mb|gb)$/i.exec(value.trim());
  if (!match) throw new Error("Enter a file size, for example 10 MB.");
  const size = Math.floor(Number(match[1]) * { kb: 1e3, mb: 1e6, gb: 1e9 }[match[2]!.toLowerCase() as "kb"]);
  if (!size || size > 1e12) throw new Error("Use a positive file size up to 1 TB.");
  return size;
}

/** A height such as "1080" or "720p". */
export function parseHeight(value: string) {
  if (!/^[1-9]\d*p?$/i.test(value.trim())) throw new Error("Enter a height, for example 1080p.");
  const height = Number.parseInt(value, 10);
  if (height > 16384) throw new Error("That height is too large.");
  return height;
}

export function message(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}
