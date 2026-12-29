// The converter's Blood engine, for any host: the format catalog and the
// planner, called through JSON. Platform code supplies the WASM module and
// what its media backend and own converters can do; nothing here knows which
// backend that is.
import type { Capabilities, Job } from "../../../core/media/coding.ts";

type OutputKind = "image" | "audio" | "video" | "subtitle" | "document" | "archive" | "model";
export type Kind = OutputKind | "markup";

export interface Encoding {
  codec: string;
  label: string;
  names: string[];
  shortcuts: string[];
  video: string;
  audio: string;
  subtitle: string;
  still: boolean;
  fixed_quality: boolean;
  size_limit: boolean;
}

export interface Format {
  id: string;
  kind: OutputKind;
  encodings: Encoding[];
  setting: string;
  motion: boolean;
  suffixes: { name: string; equivalent: boolean }[];
  aliases: string[];
}

/** What the host can do: its media backend, and its own converters. */
export interface Offer {
  media?: Capabilities;
  /** Host converters: "markup", "document", "ocr", "transcribe", "archive", "mesh", "trace" and "pdf". */
  operations?: string[];
}

/** The streams of one input, as the backend probed them. */
export interface Streams {
  kind: Kind;
  durationMs: number;
  picture?: { index: number; width: number; height: number; fps: [number, number] };
  subtitle?: { index: number };
  sound?: { index: number; channels: number; sampleRate: number };
}

export interface Settings {
  format: Format;
  encoding?: string;
  quality: number;
  width?: number;
  height?: number;
  maxBytes?: number;
}

export interface Plan {
  operation: "media" | "text" | "transcribe" | "archive" | "mesh";
  width: number;
  height: number;
  video_bps: number;
  audio_bps: number;
  estimated_bytes: number;
  animation: boolean;
  fps_limit: number;
  /** What the media backend runs, for a media operation. */
  job: Job | null;
}

type Request = (input: number, length: number, output: number, capacity: number) => bigint;

interface Core extends WebAssembly.Exports {
  memory: WebAssembly.Memory;
  __wasm_call_ctors(): void;
  blood_alloc(bytes: number, alignment: number): number;
  blood_free(pointer: number, bytes: number): void;
  oc_convert_plan: Request;
  oc_convert_formats: Request;
}

export function encodingFor({ format, encoding }: Pick<Settings, "format" | "encoding">): Encoding {
  const selected = encoding ? format.encodings.find((e) => e.codec === encoding) : format.encodings[0];
  if (!selected) throw new Error(`Choose a supported encoding for ${format.id.toUpperCase()}.`);
  return selected;
}

/** The planner's input for one source and the chosen settings. */
export function requestFor(source: Streams, settings: Settings, measuredBytes = 0) {
  const { format, quality, height, maxBytes } = settings;
  const picture = source.picture;
  return {
    kind: format.kind,
    moving: source.kind === "video",
    picture: Boolean(picture),
    format: format.id,
    encoding: encodingFor(settings).codec,
    quality,
    width: picture?.width ?? 0,
    height: picture?.height ?? 0,
    max_height: height ?? 0,
    max_width: settings.width ?? 0,
    max_bytes: maxBytes ?? 0,
    measured_bytes: measuredBytes,
    duration_ms: source.durationMs,
    fps_n: picture?.fps[0] ?? 0,
    fps_d: picture?.fps[1] ?? 1,
    sample_rate: source.sound?.sampleRate ?? 0,
    channels: source.sound?.channels ?? 0,
    video_stream: picture?.index ?? 0,
    audio_stream: source.sound?.index ?? 0,
    subtitle_stream: source.subtitle?.index ?? 0,
  };
}

export const rebuild = "Rebuild the OpenCut conversion engine.";

/** The two engine entry points, with JSON in and out. */
export function bindEngine(wasm: WebAssembly.Module) {
  const core = new WebAssembly.Instance(wasm).exports as Core;
  if (!core.oc_convert_formats || !core.oc_convert_plan) throw new Error(rebuild);
  core.__wasm_call_ctors();
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();

  function bind<T>(call: Request) {
    let capacity = 4096;
    return (value: unknown): T => {
      const input = encoder.encode(JSON.stringify(value));
      for (let attempt = 0; attempt < 2; attempt++) {
        const total = input.length + capacity;
        if (total > 0xffffffff) break;
        const start = core.blood_alloc(total, 16) >>> 0;
        if (!start) throw new Error("Cannot allocate the conversion request.");
        try {
          const out = start + input.length;
          new Uint8Array(core.memory.buffer, start, input.length).set(input);
          const length = Number(call(start, input.length, out, capacity));
          if (length <= 0) break;
          if (length <= capacity) return JSON.parse(decoder.decode(new Uint8Array(core.memory.buffer, out, length)));
          // Blood reports the exact size without writing partial JSON. Keep it
          // for later calls so selecting another file takes just one request.
          capacity = length;
        } finally {
          core.blood_free(start, total);
        }
      }
      throw new Error("Invalid response from the OpenCut conversion engine.");
    };
  }

  const formats = bind<Format[]>(core.oc_convert_formats);
  const plan = bind<Plan & { error: string }>(core.oc_convert_plan);
  return {
    formats: (offer: Offer & { sources?: { kind: Kind; sound: boolean }[] }) => formats(offer),
    plan: (request: ReturnType<typeof requestFor>) => plan(request),
  };
}

/**
 * The catalog and the formats one host can write for each combination of
 * inputs. Each combination is asked once, whatever the batch size.
 */
export function createCatalog(wasm: WebAssembly.Module, offer?: Offer) {
  const engine = bindEngine(wasm);
  const catalog = engine.formats({});
  // An older local WASM build can export both functions but still return
  // an older catalog. Fail before showing any choices.
  if (!catalog.length || catalog.some((f) => !f.encodings?.length || typeof f.encodings[0].still !== "boolean"))
    throw new Error(rebuild);
  const menus = new Map<string, Map<string, Format>>();
  function compatible(inputs: { kind: Kind; sound: boolean }[], restricted = true) {
    const streams = new Map(inputs.map((s) => [s.kind + ":" + s.sound, s]));
    const key = (restricted ? "offer/" : "") + [...streams.keys()].sort().join("/");
    let menu = menus.get(key);
    if (!menu) {
      const choices = engine.formats({ ...(restricted ? offer : {}), sources: [...streams.values()] });
      menu = new Map(choices.map((format) => [format.id, format]));
      menus.set(key, menu);
    }
    return menu;
  }

  function outputs<T extends Pick<Streams, "kind" | "sound">>(...files: T[]) {
    return compatible(files.map((file) => ({ kind: file.kind, sound: Boolean(file.sound) })));
  }

  // Names for a menu before any file is read: every format these kinds allow.
  function suggestions(kinds: Set<Kind>) {
    const sources = [...kinds].map((kind) => ({ kind, sound: kind === "video" || kind === "audio" }));
    return [...compatible(sources, false).values()];
  }

  function supports(source: Pick<Streams, "kind" | "sound">, settings: Settings) {
    const requested = encodingFor(settings);
    return (
      outputs(source)
        .get(settings.format.id)
        ?.encodings.some((e) => e.codec === requested.codec) ?? false
    );
  }

  function plan(source: Streams, settings: Settings, measuredBytes = 0): Plan {
    const result = engine.plan(requestFor(source, settings, measuredBytes));
    if (result.error) throw new Error(result.error);
    return result;
  }

  return { wasm, catalog, offer, outputs, supports, plan, suggestions };
}
