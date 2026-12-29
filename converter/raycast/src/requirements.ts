import { extname } from "node:path";
import {
  encodingFor,
  formatTitle,
  matchingExtensions,
  namedEncoding,
  namedOutput,
  outputExtension,
  parseDestination,
  type Conversion,
  type Destination,
  type Format,
} from "./formats.ts";

export interface Requirements {
  targets: Destination[];
  maxBytes?: number;
  width?: number;
  height?: number;
  description: string;
}

const units: Record<string, number> = { kb: 1000, mb: 1e6, gb: 1e9, kib: 1024, mib: 1024 ** 2, gib: 1024 ** 3 };
const invalid = "Paste accepted formats and an optional maximum, like “JPG or PNG under 2 MB”.";
const unsupported = "Use one maximum file size and optional maximum dimensions for all formats.";

// Resolve the complete media type before treating slashes as list separators.
// The first compatible writer is the default when no codec was specified.
const mediaTypes = new Map<string, string[]>([
  ["audio/mpeg", ["mp3"]],
  ["audio/mp4", ["m4a"]],
  ["audio/ogg", ["ogg", "opus"]],
  ["audio/aac", ["aac"]],
  ["audio/flac", ["flac"]],
  ["audio/wav", ["wav"]],
  ["audio/x-wav", ["wav"]],
  ["audio/x-aiff", ["aiff"]],
  ["video/quicktime", ["mov"]],
  ["video/ogg", ["ogv"]],
  ["video/mp4", ["mp4"]],
  ["video/webm", ["webm"]],
  ["video/mpeg", ["mpeg"]],
  ["video/x-matroska", ["mkv"]],
  ["video/x-msvideo", ["avi"]],
  ["image/jpeg", ["jpg"]],
  ["image/png", ["png"]],
  ["image/webp", ["webp"]],
  ["image/gif", ["gif"]],
  ["image/avif", ["avif"]],
  ["image/apng", ["apng"]],
  ["image/tiff", ["tiff"]],
  ["image/bmp", ["bmp"]],
  ["image/heic", ["heic"]],
  ["image/jp2", ["jp2"]],
  ["image/jxl", ["jxl"]],
  ["image/svg+xml", ["svg"]],
  ["text/plain", ["txt"]],
  ["text/html", ["html"]],
  ["text/markdown", ["md"]],
  ["text/vtt", ["vtt"]],
  ["application/pdf", ["pdf"]],
  ["application/zip", ["zip"]],
  ["application/ttml+xml", ["ttml"]],
  ["application/vnd.openxmlformats-officedocument.wordprocessingml.document", ["docx"]],
]);

function resolveMedia(catalog: Format[], text: string) {
  // A comma inside a codecs parameter is part of the constraint. Refuse
  // unsupported lists as a whole instead of treating a codec as another file.
  return text.replace(
    /\b((?:audio|video|image|text|application|model)\s*\/\s*[\w+-]*(?:\.[\w+-]+)*)(?:\s*;\s*codecs?\s*=\s*(?:"([^"]*)"|([\w.-]+(?:\s*,\s*(?!\w+\s*\/)[\w.-]+)*)))?/g,
    (_: string, media: string, quoted?: string, value?: string) => {
      const type = media.replace(/\s/g, "");
      const ids = mediaTypes.get(type);
      if (!ids) throw new Error(`Unsupported media type “${type}”.`);
      const codec = quoted ?? value;
      if (codec === undefined) return ids[0];
      for (const id of ids) {
        const format = catalog.find((f) => f.id === id);
        if (format && namedEncoding(format, codec)) return format.setting ? id + " " + codec : id;
      }
      throw new Error(`Unsupported codec “${codec}” for ${type}.`);
    },
  );
}

// Match complete alternatives, not individual words in surrounding prose.
// Unknown qualifications must not turn a constrained request into a default.
function acceptedOutputs(catalog: Format[], text: string) {
  const names = text
    .replace(/^.*?\bas\s+(?:an?\s+)?/, "")
    .replace(
      /\b(?:per file|size limit|files?|formats?|types?|uploads?|accepted|allowed|supported|only|max(?:imum)?|size|dimensions|each|under|below|less than|smaller than)\b/g,
      " ",
    )
    .replace(/[()<>:]/g, " ")
    .replace(/\.(?=\s|$)/g, " | ");
  const alternatives = resolveMedia(catalog, names).split(/[,;|/]|\bor\b/);
  const accepted = new Map<string, Destination>();
  for (const part of alternatives) {
    const list = part
      .split(/\band\b/)
      .map((name) => name.replace(/\s+/g, " ").trim())
      .filter(Boolean);
    for (let name of list) {
      if (name.endsWith("s") && !namedOutput(catalog, name) && namedOutput(catalog, name.slice(0, -1)))
        name = name.slice(0, -1);
      const target = parseDestination(catalog, name);
      // "JPG and PNG" is a list. "MP4 HEVC and AAC" may describe two
      // streams of one movie. Require an explicit alternative in that case.
      if (target.encoding && list.length > 1) throw new Error("Use “or” between formats with codec settings.");
      const key = outputExtension(target);
      const previous = accepted.get(key);
      if (previous && previous.encoding !== target.encoding)
        throw new Error(`Choose one encoding for ${formatTitle(target)}.`);
      if (!previous || !target.suffix) accepted.set(key, target);
    }
  }
  if (!accepted.size) throw new Error(invalid);
  // JPG already covers .jpeg. A list of .jpg and .jpeg allows just those two.
  return [...accepted.values()].filter((target) => {
    const general = accepted.get(target.format.id);
    if (!target.suffix || !general || general.suffix || general.encoding !== target.encoding) return true;
    return !matchingExtensions(general).includes(target.suffix);
  });
}

// Parse a small set of explicit upload constraints locally. Never retain the
// pasted text, infer a minimum as a maximum, or pass any of it to FFmpeg.
export function parseRequirements(catalog: Format[], raw: string): Requirements {
  if (!raw.trim() || raw.length > 4096) throw new Error(invalid);
  let text = raw
    .normalize("NFKC")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .replace(/\b(kilo|mega|giga)bytes?\b/g, (_, unit: string) => unit[0] + "b")
    .replace(
      /\b(?:no (?:more|greater|larger|bigger) than|(?:must not|cannot|can't|may not|not to|should not) exceed|up to|at most)\b/g,
      "max",
    )
    .replace(/<=|≤/g, " max ");
  if (
    /\b(?:min(?:imum)?|at least|over|above|larger than|more than|exact(?:ly)?|between|not|no|except|excluding|without|unsupported|forbidden|combined|total|unaccepted|disallowed|copy)\b|[>≥]/.test(
      text,
    )
  )
    throw new Error(unsupported);

  const labels: string[] = [];
  const rules: Requirements = { targets: [], description: "" };
  text = text.replace(
    /\b(\d+(?:[.,]\d+)?)\s*([kmg]i?b)\b/g,
    (_match: string, number: string, unit: string, index: number) => {
      if (rules.maxBytes || /[-.,]$/.test(text.slice(0, index))) throw new Error(unsupported);
      const value = Number(number.replace(/,(?=\d{3}$)/, "").replace(",", "."));
      const strict = /(?:<|\b(?:under|below|less than|smaller than))\s*:? *$/.test(text.slice(0, index));
      const amount = value * units[unit];
      const limit = strict ? Math.ceil(amount) - 1 : Math.floor(amount);
      if (limit < 1 || limit > 1e12 || !Number.isSafeInteger(limit)) throw new Error(unsupported);
      rules.maxBytes = limit;
      labels.push((strict ? "Under " : "Max ") + value + " " + unit.toUpperCase().replace("IB", "iB"));
      return " ";
    },
  );
  text = text.replace(
    /\b(\d+)\s*(?:px|pixels?)?\s*[x×]\s*(\d+)\s*(?:px|pixels?)?\b/g,
    (match: string, w: string, h: string, index: number) => {
      const prefix = text.slice(0, index);
      const suffix = text.slice(index + match.length);
      if (rules.width || !(/\bmax(?:imum)?\b\.?[^.,;0-9]{0,40}$/.test(prefix) || /^\s*max(?:imum)?\b/.test(suffix)))
        throw new Error(unsupported);
      rules.width = Number(w);
      rules.height = Number(h);
      if (!rules.width || !rules.height || Math.max(rules.width, rules.height) > 0xffffffff)
        throw new Error(unsupported);
      labels.push("Max " + w + " × " + h);
      return " ";
    },
  );
  rules.targets = acceptedOutputs(catalog, text);
  const titles = rules.targets.map((target) => {
    const encoding = encodingFor(target);
    if (rules.maxBytes && target.encoding && !encoding.size_limit)
      throw new Error(`${formatTitle(target)} with ${encoding.label} does not support a file size limit.`);
    return [formatTitle(target), target.encoding && encoding.label].filter(Boolean).join(" ");
  });
  rules.description = [titles.join(" / "), ...labels].join(" · ");
  return rules;
}

export function forUpload(ranked: Format[], paths: string[], rules: Requirements) {
  const choices: Destination[] = [];
  for (const format of ranked) {
    if (rules.width && format.kind !== "image" && format.kind !== "video") continue;
    for (const target of rules.targets) {
      if (target.format.id !== format.id) continue;
      const encodings = format.encodings.filter(
        (e) => (!rules.maxBytes || e.size_limit) && (!target.encoding || target.encoding === e.codec),
      );
      if (encodings.length) choices.push({ ...target, format: { ...format, encodings } });
    }
  }
  // Among accepted destinations, keep the most originals unchanged.
  // Ties preserve the usual ranking.
  const counts = new Map<string, number>();
  for (const path of paths) {
    const suffix = extname(path).slice(1).toLowerCase();
    counts.set(suffix, (counts.get(suffix) ?? 0) + 1);
  }
  const matches = (choice: Destination) =>
    matchingExtensions(choice).reduce((total, suffix) => total + (counts.get(suffix) ?? 0), 0);
  return choices.sort((a, b) => matches(b) - matches(a));
}

export function withLimits(options: Conversion, rules?: Requirements): Conversion {
  if (!rules) return options;
  return {
    ...options,
    maxBytes: rules.maxBytes ?? (encodingFor(options).size_limit ? options.maxBytes : undefined),
    width: rules.width ?? options.width,
    height: rules.height ?? options.height,
  };
}
