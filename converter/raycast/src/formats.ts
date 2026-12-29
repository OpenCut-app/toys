import { validExample, type Example } from "./preference.ts";
import type { Dimensions, ImageReader } from "./images.ts";

type OutputKind = "image" | "audio" | "video" | "subtitle" | "document" | "archive" | "model";
export type Kind = OutputKind | "markup";

export interface Source {
  path: string;
  kind: Kind;
  durationMs: number;
  size?: number;
  codec?: string;
  contentId?: string;
  motionPath?: string;
  reader?: ImageReader;
  pages?: Dimensions[];
  picture?: { index: number; width: number; height: number; fps: [number, number] };
  subtitle?: { index: number };
  sound?: { index: number; channels: number; sampleRate: number; codec?: string };
}

export interface Encoding {
  codec: string;
  label: string;
  names: string[];
  shortcuts: string[];
  encoder: string;
  soundtrack: string;
  fixed_quality: boolean;
  size_limit: boolean;
}

export interface Format {
  id: string;
  kind: OutputKind;
  encodings: Encoding[];
  setting: string;
  motion: string;
  suffixes: { name: string; equivalent: boolean }[];
  aliases: string[];
}

export interface Destination {
  format: Format;
  suffix?: string;
  encoding?: string;
}

// Count the items to publish, after a Live Photo has become one input.
// A batch of pages or files makes one PDF in selection order.
export function outputCount(format: Format, inputs: number) {
  return format.id === "pdf" && inputs > 1 ? 1 : inputs;
}

export function encodingFor({ format, encoding }: Destination): Encoding {
  const selected = encoding ? format.encodings.find((e) => e.codec === encoding) : format.encodings[0];
  if (!selected) throw new Error(`Choose a supported encoding for ${formatTitle(format)}.`);
  return selected;
}

export function outputExtension({ format, suffix }: Destination) {
  if (suffix && suffix !== format.id && !format.suffixes.some((s) => s.name === suffix))
    throw new Error(`Choose a supported filename extension for ${formatTitle(format)}.`);
  return suffix ?? format.id;
}

// A format name allows conventional spellings. A dotted filename request
// selects just that extension, even when it is also the canonical ID.
export function matchingExtensions(output: Destination) {
  const { format, suffix } = output;
  return suffix
    ? [outputExtension(output)]
    : [format.id, ...format.suffixes.filter((s) => s.equivalent).map((s) => s.name)];
}

// Picker rows are names for a destination. Ranking, history and the planner
// always use the one format underneath them.
export function outputNames(format: Format, choice?: string): Destination[] {
  return [
    { format },
    ...format.suffixes.filter((s) => !s.equivalent || s.name === choice).map((s) => ({ format, suffix: s.name })),
  ];
}

export function namedOutput(catalog: Format[], name: string): Destination | undefined {
  const dotted = name.startsWith(".");
  const value = dotted ? name.slice(1) : name;
  for (const format of catalog) {
    if (format.id === value) return dotted ? { format, suffix: value } : { format };
    const suffix = format.suffixes.find((s) => s.name === value);
    if (suffix) return dotted || !suffix.equivalent ? { format, suffix: value } : { format };
    if (!dotted && format.aliases.includes(value)) return { format };
  }
}

function encodingNames({ codec, label, names, shortcuts }: Encoding) {
  return [...new Set([codec, label.toLowerCase(), ...names, ...shortcuts].filter(Boolean))];
}

export function namedEncoding(format: Format, name: string) {
  return format.encodings.find((e) => encodingNames(e).includes(name));
}

export function parseDestination(catalog: Format[], name: string, shortcut = false): Destination {
  const exact = namedOutput(catalog, name) ?? (shortcut ? encodingShortcut(catalog, name) : undefined);
  if (exact) return exact;
  const [first, ...rest] = name.split(" ");
  const output = namedOutput(catalog, first);
  if (!output) throw new Error(`Unknown output format “${name}”. Choose a format from the list.`);
  const setting = rest.join(" ");
  const encoding = namedEncoding(output.format, setting);
  if (!encoding) throw new Error(`Cannot apply “${setting}” to ${formatTitle(output)}.`);
  return { ...output, encoding: encoding.codec };
}

interface Limits {
  height?: number;
  width?: number;
  maxBytes?: number;
  copy?: boolean;
}

export type Target = Limits & Partial<Destination>;

export function parseLimit(value: string) {
  const match = /^(\d+(?:\.\d+)?)\s*(kb|mb|gb)$/i.exec(value.trim());
  if (!match) throw new Error("Specify a file size, for example 10 MB.");
  const multiplier = { kb: 1e3, mb: 1e6, gb: 1e9 }[match[2].toLowerCase()]!;
  const bytes = Math.floor(Number(match[1]) * multiplier);
  if (!bytes || bytes > 1e12) throw new Error("Use a positive file size up to 1 TB.");
  return bytes;
}

export function parseHeight(value: string) {
  if (!/^[1-9]\d*p?$/i.test(value.trim())) throw new Error("Enter a height, for example 1080p.");
  const height = Number.parseInt(value, 10);
  if (!Number.isSafeInteger(height) || height > 0xffffffff) throw new Error("That height is too large.");
  return height;
}

// Only an explicit shortcut can stand on its own. A dotted name requests
// a file extension, so ".hevc" never writes an MP4.
function encodingShortcut(catalog: Format[], name: string): Destination | undefined {
  for (const format of catalog) {
    const encoding = format.encodings.find((e) => e.shortcuts.includes(name));
    if (encoding) return { format, encoding: encoding.codec };
  }
}

export function parseTarget(formats: Format[], value = "", fileCount = 1): Target {
  if (!value.trim()) return {};
  const words = value
    .trim()
    .toLowerCase()
    .replace(/(\d)\s+(kb|mb|gb)\b/g, "$1$2")
    .split(/\s+/);
  const target: Target = {};
  const names = [words[0]];
  for (const word of words.slice(1)) {
    if (word === "copy" && !target.copy) target.copy = true;
    else if (/^\d+p$/.test(word) && !target.height) target.height = parseHeight(word);
    else if (/^\d+(?:\.\d+)?[kmg]b$/.test(word) && !target.maxBytes) target.maxBytes = parseLimit(word);
    else names.push(word);
  }
  const name = names.join(" ");
  const output = parseDestination(formats, name, true);
  const { format } = output;
  if (target.height && format.kind !== "image" && format.kind !== "video")
    throw new Error(`Cannot resize ${formatTitle(output)}.`);
  if (target.maxBytes) {
    // A cap can narrow an unspecified codec, but never override a named one.
    const encoding = output.encoding ? encodingFor(output) : format.encodings.find((e) => e.size_limit);
    if (!encoding?.size_limit) {
      const label = encoding?.label ? ` with ${encoding.label}` : "";
      throw new Error(`${formatTitle(output)}${label} does not support a file size limit.`);
    }
    if (format.setting) output.encoding = encoding.codec;
  }
  if (target.copy && outputCount(format, fileCount) > 1)
    throw new Error("Copy works with one file. Remove “copy” to convert the batch.");
  return { ...target, ...output };
}

interface Preferences {
  quality: number;
  location: "source" | "downloads" | "custom";
  folder?: string;
}

interface HistoryEntry extends Preferences {
  encoding?: string;
  recent?: Example[];
  count: number;
  lastUsed: number;
}

export type History = Record<string, HistoryEntry | undefined>;

export function readHistory(stored: string | undefined, catalog: Format[]): History {
  const history: History = {};
  if (!stored) return history;
  try {
    const saved = JSON.parse(stored);
    // Fold previously separate codec and filename preferences into the
    // container. The most recent job supplies settings, all supply evidence.
    for (const [key, entry] of Object.entries(saved) as [string, HistoryEntry][]) {
      const destination = namedOutput(catalog, key) ?? encodingShortcut(catalog, key);
      if (!destination || !entry || ![60, 82, 95].includes(entry.quality)) continue;
      if (!["source", "downloads", "custom"].includes(entry.location)) continue;
      if (entry.location === "custom" && (typeof entry.folder !== "string" || !entry.folder)) continue;
      if (!Number.isSafeInteger(entry.count) || entry.count < 0 || !Number.isFinite(entry.lastUsed)) continue;
      const { format } = destination;
      const previous = history[format.id];
      const encoding = destination.encoding ?? entry.encoding;
      const latest = previous && previous.lastUsed > entry.lastUsed ? previous : { ...entry, encoding };
      const recent = Array.isArray(entry.recent) ? entry.recent.filter(validExample) : [];
      history[format.id] = {
        quality: latest.quality,
        location: latest.location,
        folder: latest.location === "custom" ? latest.folder : undefined,
        encoding: format.encodings.find((e) => e.codec === latest.encoding)?.codec,
        lastUsed: latest.lastUsed,
        count: Math.min(Number.MAX_SAFE_INTEGER, entry.count + (previous?.count ?? 0)),
        recent: [...recent, ...(previous?.recent ?? [])].sort((a, b) => b.at - a.at).slice(0, 48),
      };
    }
  } catch {
    // Invalid preferences should never block a conversion.
  }
  return history;
}

export type Conversion = Preferences & Limits & Destination & { reencode?: boolean };

export function settingsFor(format: Format, history: History): Conversion {
  const { quality = 82, location = "source", folder, encoding } = history[format.id] ?? {};
  const selected = format.encodings.find((e) => e.codec === encoding) ?? format.encodings[0];
  return { format, quality, location, folder, encoding: format.setting ? selected.codec : undefined };
}

export function remember(history: History, options: Conversion, learned: Example[] = []): History {
  const { format, quality, location, folder, encoding } = options;
  return {
    ...history,
    [format.id]: {
      encoding,
      quality,
      location,
      folder: location === "custom" ? folder : undefined,
      count: (history[format.id]?.count ?? 0) + 1,
      lastUsed: Date.now(),
      recent: [...learned, ...(history[format.id]?.recent ?? [])].slice(0, 48),
    },
  };
}

export function fileCount(count: number, kind?: Kind) {
  const name = kind === "audio" ? "audio file" : (kind ?? "file");
  return `${count} ${name}${count === 1 ? "" : "s"}`;
}

const searchTerms: Record<string, string> = {
  txt: "Plain Text OCR Transcript Transcribe Speech Recognition Extract Text",
  docx: "Microsoft Word Editable Document DOCX",
  html: "HTML Web Page",
  md: "Markdown MD",
  zip: "Compressed Archive ZIP",
  glb: "Binary glTF 3D Model",
  obj: "Wavefront Mesh",
  stl: "3D Print Stereolithography",
  fbx: "Autodesk Model",
  usdz: "Apple AR Quick Look USD",
  webp: "WebP Image",
  jpg: "JPEG Image",
  png: "Portable Network Graphics",
  avif: "AV1 Image",
  gif: "Animated GIF Loop",
  tiff: "Tagged Image File",
  bmp: "Bitmap Image",
  ico: "Windows Icon",
  mp4: "MPEG-4 Video H.265",
  mov: "QuickTime Movie",
  webm: "WebM Video",
  mkv: "Matroska Video",
  avi: "Interleave",
  mp3: "MP3 Audio",
  wav: "Waveform Audio PCM",
  m4a: "MPEG-4 Audio Apple Lossless",
  flac: "Lossless Audio",
  aac: "Advanced Audio Coding",
  ogg: "Ogg Vorbis Audio",
  opus: "Opus Audio",
  apng: "Animated PNG",
  svg: "Vector Trace Scalable Vector Graphics SVGZ",
  psd: "Photoshop",
  pdf: "Portable Document",
  jxl: "JPEG XL",
  jp2: "JPEG 2000 J2K",
  ass: "SSA SubStation Alpha",
  aiff: "AIFC",
  heic: "HEIF iPhone Photo",
  m4r: "iPhone Ringtone",
  m4b: "Audiobook",
  wv: "WavPack Lossless",
};

const names: Record<string, string> = {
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

export function formatTitle(output: Pick<Format, "id"> | Destination) {
  const id = "format" in output ? outputExtension(output) : output.id;
  return names[id] ?? id.toUpperCase();
}

export function formatKeywords(format: Format, suffix?: string) {
  const extensions = matchingExtensions({ format, suffix });
  return [
    format.kind,
    ...format.aliases,
    ...extensions,
    ...extensions.map((extension) => "." + extension),
    ...format.encodings.flatMap(encodingNames),
    searchTerms[format.id],
    ...(suffix && suffix !== format.id ? [searchTerms[suffix]] : []),
  ].filter(Boolean);
}

export function bytes(size: number) {
  if (size < 1000) return `${size} B`;
  if (size < 1e6) return `${Number((size / 1000).toFixed(1))} KB`;
  if (size < 1e9) return `${Number((size / 1e6).toFixed(2))} MB`;
  return `${Number((size / 1e9).toFixed(2))} GB`;
}
