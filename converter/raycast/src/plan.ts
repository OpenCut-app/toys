import { extname } from "node:path";
import {
  encodingFor,
  formatTitle,
  matchingExtensions,
  outputCount,
  outputExtension,
  type Conversion,
  type Format,
  type Kind,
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
  const { codec, encoder, soundtrack } = encodingFor(options);
  if (!encoder && source.kind !== "video") return false;
  if (format.setting && source.sound && soundtrack && source.sound.codec !== soundtrack) return false;
  // Never treat a matching extension as proof of a requested stream encoding.
  return !codec || source.codec === codec || (!source.codec && !format.setting);
}

export interface Plan {
  operation: "media" | "text" | "transcribe" | "archive" | "mesh";
  width: number;
  height: number;
  video_bps: number;
  audio_bps: number;
  estimated_bytes: number;
  video_args: string[];
  audio_args: string[];
  subtitle_args: string[];
  animation: boolean;
  fps_limit: number;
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

export function createEngine(wasm: WebAssembly.Module, encoders?: Set<string>) {
  const core = new WebAssembly.Instance(wasm).exports as Core;
  const rebuild = "Rebuild the OpenCut conversion engine.";
  if (!core.oc_convert_formats || !core.oc_convert_plan) throw new Error(rebuild);
  core.__wasm_call_ctors();

  function bind<T>(call: Request) {
    let capacity = 4096;
    return (value: unknown): T => {
      const input = Buffer.from(JSON.stringify(value));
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
          if (length <= capacity) return JSON.parse(Buffer.from(core.memory.buffer, out, length).toString());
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
  const makePlan = bind<Plan & { error: string }>(core.oc_convert_plan);
  const catalog = formats({});
  // An existing local WASM build can export both functions but still return
  // the old single-encoder catalog. Fail before opening the picker.
  if (!catalog.length || catalog.some((f) => !f.encodings?.length || !f.encodings[0].shortcuts))
    throw new Error(rebuild);
  // Ask Blood about each combination of streams once, regardless of batch
  // size. The result includes only encodings usable for the whole selection.
  const menus = new Map<string, Map<string, Format>>();
  function compatible(inputs: { kind: Kind; sound: boolean }[], installed?: Set<string>) {
    const streams = new Map(inputs.map((s) => [s.kind + ":" + s.sound, s]));
    const key = (installed ? "installed/" : "") + [...streams.keys()].sort().join("/");
    let menu = menus.get(key);
    if (!menu) {
      const choices = formats({ encoders: installed && [...installed], sources: [...streams.values()] });
      menu = new Map(choices.map((format) => [format.id, format]));
      menus.set(key, menu);
    }
    return menu;
  }

  function outputs(...files: Source[]) {
    return compatible(
      files.map((file) => ({ kind: file.kind, sound: Boolean(file.sound) })),
      encoders,
    );
  }

  function suggestions(kinds: Set<Kind>) {
    const sources = [...kinds].map((kind) => ({ kind, sound: kind === "video" || kind === "audio" }));
    return [...compatible(sources).values()];
  }

  function supports(source: Source, options: Conversion) {
    const requested = encodingFor(options);
    return (
      outputs(source)
        .get(options.format.id)
        ?.encodings.some((e) => e.codec === requested.codec) ?? false
    );
  }

  function plan(source: Source, options: Conversion, measuredBytes = 0): Plan {
    const { format, quality, height, maxBytes } = options;
    if (!supports(source, options)) {
      throw new Error(`Cannot convert this file to ${formatTitle(options)} with the installed codecs.`);
    }
    const stillClip = (source.kind === "image" || source.kind === "document") && format.kind === "video";
    const waveform = source.kind === "audio" && format.kind === "video";
    const picture = waveform ? { width: 1280, height: 720, fps: [30, 1] } : source.picture;
    const input = {
      kind: format.kind,
      moving: source.kind === "video",
      format: format.id,
      encoding: encodingFor(options).codec,
      quality,
      width: picture?.width ?? 0,
      height: picture?.height ?? 0,
      max_height: height ?? 0,
      max_width: options.width ?? 0,
      max_bytes: maxBytes ?? 0,
      measured_bytes: measuredBytes,
      duration_ms: stillClip ? 5000 : source.durationMs,
      fps_n: stillClip ? 30 : (picture?.fps[0] ?? 0),
      fps_d: stillClip ? 1 : (picture?.fps[1] ?? 1),
      sample_rate: source.sound?.sampleRate ?? 0,
      channels: source.sound?.channels ?? 0,
    };
    const result = makePlan(input);
    if (result.error) throw new Error(result.error);
    return result;
  }

  return { wasm, catalog, outputs, supports, plan, suggestions };
}

export type Engine = ReturnType<typeof createEngine>;
export type Planner = Engine["plan"];
