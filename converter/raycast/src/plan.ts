import { extname } from "node:path";
import { createCatalog, type Offer } from "../../host/engine.ts";
import {
  encodingFor,
  formatTitle,
  matchingExtensions,
  outputCount,
  outputExtension,
  type Conversion,
  type Source,
} from "./formats.ts";

// An explicit change between conventional suffixes (e.g. .jpeg to .jpg)
// needs a new filename, but the original bytes can be retained.
export function canReuseSource(source: Source, options: Conversion, inputs = 1) {
  const { format, width, height, maxBytes, location, reencode } = options;
  if (outputCount(format, inputs) < inputs || location !== "source" || reencode) return false;
  if (width || height) {
    const pictures = source.pages ?? (source.picture ? [source.picture] : []);
    if (!pictures.length || pictures.some((p) => (width && p.width > width) || (height && p.height > height)))
      return false;
  }
  if (maxBytes && (source.size === undefined || source.size > maxBytes)) return false;
  const suffix = extname(source.path).slice(1).toLowerCase();
  const target = outputExtension(options);
  if (target !== suffix) {
    const conventional = matchingExtensions({ format });
    if (!conventional.includes(suffix) || !conventional.includes(target)) return false;
  }
  if (source.kind === "markup") return source.codec === format.id;
  if (source.reader === "pdf" && format.id === "pdf") return true;
  if (source.kind !== format.kind && !(source.kind === "video" && format.motion)) return false;
  const { codec, still, audio } = encodingFor(options);
  if (!still && source.kind !== "video") return false;
  if (format.setting && source.sound && audio && source.sound.codec !== audio) return false;
  // Never treat a matching extension as proof of a requested stream encoding.
  return !codec || source.codec === codec || (!source.codec && !format.setting);
}

export type { Plan } from "../../host/engine.ts";

// The catalog for this extension. With an offer, menus and plans are limited
// to what the installed media backend and local converters can produce.
export function createEngine(wasm: WebAssembly.Module, offer?: Offer) {
  const engine = createCatalog(wasm, offer);

  function plan(source: Source, options: Conversion, measuredBytes = 0) {
    if (!engine.supports(source, options)) {
      throw new Error(`Cannot convert this file to ${formatTitle(options)} with the installed codecs.`);
    }
    return engine.plan(source, options, measuredBytes);
  }

  return { ...engine, plan };
}

export type Engine = ReturnType<typeof createEngine>;
export type Planner = Engine["plan"];
