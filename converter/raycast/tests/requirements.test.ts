import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { createEngine } from "../src/plan.ts";
import { installed } from "./installed.ts";
import { parseRequirements } from "../src/requirements.ts";
import { destinationsFor, selectionFor, learn, makeJob } from "../src/targets.ts";
import { alreadyMatches } from "../src/batch.ts";
import { encodingFor, outputExtension, type Source } from "../src/formats.ts";

const engine = createEngine(
  await WebAssembly.compile(await readFile(new URL("../assets/convert.wasm", import.meta.url))),
);
const parse = (text: string) => parseRequirements(engine.catalog, text);
const ids = (text: string) => parse(text).targets.map((target) => target.format.id);
function prepare(paths: string[], text: string, choice?: string) {
  const rules = parse(text);
  return makeJob(selectionFor(paths, engine, {}, undefined, rules), {}, choice);
}

test("markup media types never suggest plain text as an upload alternative", () => {
  assert.equal(prepare(["page.htm"], "text/markdown")?.options.format.id, "md");
  assert.equal(prepare(["notes.md"], "text/html")?.options.format.id, "html");
  assert.equal(prepare(["page.pdf"], "text/html or text/markdown"), undefined);
});

test("common site wording, aliases and units preserve the precise upload limit", () => {
  const example = parse("Only JPG or PNG files under 2 MB.");
  assert.deepEqual(example.targets.map(outputExtension), ["jpg", "png"]);
  assert.equal(example.maxBytes, 1_999_999);
  assert.equal(example.description, "JPG / PNG · Under 2 MB");
  const cases: [string, string[], number][] = [
    ["File types: image/jpeg, image/png. Max. 2MB", ["jpg", "png"], 2_000_000],
    ["Files may not exceed 1.5 MiB. Allowed: .jpg, .jpeg.", ["jpg", "jpeg"], 1_572_864],
    ["Upload .webp (up to 2,5 megabytes)", ["webp"], 2_500_000],
    ["MP4 or MOV files smaller than 10 MB", ["mp4", "mov"], 9_999_999],
    ["PDF≤500KB", ["pdf"], 500_000],
    ["GIF < 1 MB", ["gif"], 999_999],
    ["JPGs and PNGs no larger than 2 MB each.", ["jpg", "png"], 2_000_000],
    ["audio/mpeg, audio/ogg, max 8 MB", ["mp3", "ogg"], 8_000_000],
    ["audio/ogg; codecs=opus, max 8 MB", ["opus"], 8_000_000],
    ["JPG or PNG up to 2 MB per file", ["jpg", "png"], 2_000_000],
    ["PNG, JPG, or PDF. Size limit 5MB.", ["png", "jpg", "pdf"], 5_000_000],
    ["Accepted formats: video/quicktime or video/mp4. Max size: 2 GB.", ["mov", "mp4"], 2_000_000_000],
  ];
  for (const [raw, formats, bytes] of cases) {
    const rules = parse(raw);
    assert.deepEqual(rules.targets.map(outputExtension), formats, raw);
    assert.equal(rules.maxBytes, bytes, raw);
  }
  assert.equal(parse("Only JPEG").maxBytes, undefined);
});

test("incomplete, negative, exact or conflicting constraints never become a different job", () => {
  for (const raw of [
    "",
    "hello",
    "no JPG files",
    "PNG only, not GIF",
    "JPG or PNG, minimum 2 MB",
    "jpg 2mb or png 500kb",
    "MP4 greater than 1 MB and under 5 MB",
    "jpg 0 MB",
    "mp4 -1MB",
    "jpeg exactly 512 x 512",
    "png at least 512x512",
    "PNG 900x900",
    "JPG, 2 MB total",
    "JPEG less than 10 megapixels",
    "MP3 720p",
    "MP4 under 30 seconds",
    "MP4 maximum 2mb 720p",
    "JPG > 0.5 MB",
    "Under 2 MB",
    "JPG 500 bytes",
    "mp3 copy",
    "png".repeat(1500),
  ]) {
    assert.throws(() => parse(raw), raw);
  }
  assert.equal(prepare(["clip.wav"], "Only PNG or JPEG under 2 MB"), undefined);
  assert.equal(prepare(["image.webp"], "SVG under 100 kB"), undefined);
});

test("commands, product names and content descriptions cannot add upload formats", () => {
  assert.deepEqual(ids("transcript as PDF"), ["pdf"]);
  assert.deepEqual(ids("Text and images as a PNG"), ["png"]);
  for (const text of [
    "OCR scans",
    "word count",
    "transcribe speech",
    "text must be legible",
    "copy the text",
    "editable Word document",
  ])
    assert.throws(() => parse(text), text);
});

test("a whole media type and its codec parameter identify a single representation", () => {
  for (const [type, id] of Object.entries({
    "text/vtt": "vtt",
    "text / vtt": "vtt",
    "text/plain": "txt",
    "text/html": "html",
    "text / markdown": "md",
    "image/svg+xml": "svg",
    "audio/mp4": "m4a",
    "video/mp4": "mp4",
    "video/ogg": "ogv",
    "audio/ogg": "ogg",
    "audio/ogg; codecs=opus": "opus",
    "audio/ogg; codecs=opus.": "opus",
    'audio/ogg; codecs="vorbis"': "ogg",
    "JPEG XL": "jxl",
    "JPEG 2000": "jp2",
  }))
    assert.deepEqual(ids(type), [id], type);
  assert.equal(prepare(["talk.wav"], "text/vtt"), undefined);
  assert.equal(prepare(["talk.wav"], "audio/mp4")?.options.format.kind, "audio");
  assert.equal(prepare(["talk.wav"], "audio/ogg; codecs=opus")?.options.format.id, "opus");
  assert.deepEqual(ids("JPG/PNG"), ["jpg", "png"]);
  assert.deepEqual(ids("audio/ogg; codecs=opus, audio/mpeg"), ["opus", "mp3"]);
  for (const text of [
    "text/rtf",
    "text/html; codecs=hevc",
    "text/markdown; codecs=av1",
    "text/files",
    "text/",
    "image/pdf",
    "audio/webm",
    "image/mp4",
    "audio/ogg; codecs=unknown",
    "audio/ogg; codecs=opus,mp3",
    'audio/ogg; codecs="opus, mp3"',
    "video/mp4; codecs=hevc, aac",
    "video/mp4; codecs=opus",
    "audio/mp4; profile=other",
  ])
    assert.throws(() => parse(text), text);
});

test("a codec or sample constraint travels with its own destination through ranking and planning", () => {
  for (const [text, id, codec] of [
    ["MOV ProRes", "mov", "prores"],
    ["MP4 HEVC", "mp4", "hevc"],
    ["MP4 H.265", "mp4", "hevc"],
    ['video/mp4; codecs="av1"', "mp4", "av1"],
    ["M4A ALAC", "m4a", "alac"],
    ["M4A AAC", "m4a", "aac"],
    ["WAV 24-bit", "wav", "pcm_s24le"],
    ["WAV Float", "wav", "pcm_f32le"],
  ]) {
    assert.deepEqual(ids(text), [id], text);
    const job = prepare(["clip.mkv"], text)!;
    assert.equal(encodingFor(job.options).codec, codec, text);
    assert.equal(job.options.format.encodings.length, 1);
  }
  assert.equal(prepare(["clip.mkv"], "MP4 HEVC or MOV ProRes", "mov")?.options.encoding, "prores");
  assert.equal(prepare(["clip.mkv"], "MP4 HEVC or MOV ProRes", "mp4")?.options.encoding, "hevc");
  assert.equal(outputExtension(prepare(["clip.wav"], "M4B")!.options), "m4b");
  for (const text of [
    "MP4 HEVC under 2 MB",
    "MOV ProRes 8 MB",
    "M4A ALAC 1MB",
    "WAV 32-bit integer",
    "MP4 ProRes",
    "MP4 H.266",
    "MP4 AAC",
    "MP4 HEVC and AV1",
    "MP4 HEVC and AAC",
  ])
    assert.throws(() => parse(text), text);
});

test("an upload can constrain two names for the same container independently", () => {
  const rules = parse("M4A ALAC or M4R AAC");
  const paths = ["song.wav"];
  const menu = selectionFor(paths, engine, {}, undefined, rules);
  assert.deepEqual(destinationsFor(menu).map(outputExtension), ["m4a", "m4r"]);
  assert.equal(makeJob(menu, {}, "m4a")?.options.encoding, "alac");
  assert.equal(makeJob(menu, {}, "m4r")?.options.encoding, "aac");
  assert.equal(makeJob(menu, {}, "m4b"), undefined);
  const restricted = createEngine(engine.wasm, installed("aac"));
  const sources: Source[] = [
    { path: paths[0], kind: "audio", durationMs: 2000, sound: { channels: 2, sampleRate: 44100, index: 0 } },
  ];
  const checked = selectionFor(paths, restricted, {}, sources, rules);
  assert.deepEqual(destinationsFor(checked).map(outputExtension), ["m4r"]);
  assert.equal(makeJob(checked, {}, "m4a"), undefined);
});

test("a dotted extension is exact and the upload picker favors an accepted spelling already on disk", () => {
  const source: Source = { path: "pic.JPEG", kind: "image", codec: "jpeg", durationMs: 0 };
  const paths = [source.path];
  assert.ok(alreadyMatches(source, prepare(paths, "JPG")!.options));
  assert.ok(!alreadyMatches(source, prepare(paths, ".jpg")!.options));
  assert.equal(outputExtension(prepare(paths, ".jpg or .jpeg")!.options), "jpeg");
  assert.deepEqual(parse("JPG or .jpeg").targets.map(outputExtension), ["jpg"]);
  const wave = prepare(["track.wave"], "WAV Float or .wave 24-bit", "wave")!.options;
  assert.equal(outputExtension(wave), "wave");
  assert.equal(wave.encoding, "pcm_s24le");
});

test("one accepted destination minimizes changed originals and never teaches a forced choice", () => {
  const text = "Only JPG or PNG under 2 MB";
  const paths = ["original.JPEG", "other.jpg", "graphic.PNG", "third.webp"];
  const job = prepare(paths, text)!;
  assert.equal(job.options.format.id, "jpg");
  assert.equal(job.options.maxBytes, 1_999_999);
  assert.deepEqual(job.paths, paths);
  assert.deepEqual(learn({}, job, new Set(paths), engine.catalog), {});
  assert.equal(prepare(paths, text, "png")?.options.format.id, "png");
  assert.equal(prepare(paths, text, "webp"), undefined);
  for (const [file, id] of [
    ["icon.webp", "png"],
    ["IMG_42.heic", "jpg"],
    ["scan.jpg", "jpg"],
    ["pic.png", "png"],
  ]) {
    const target = prepare([file], text)?.options;
    assert.equal(target?.format.id, id, file);
  }
  const muted = prepare(["clip.mp4", "first.webp"], "Only PNG or MP4, max file size 2 MB");
  assert.equal(muted?.options.format.id, "mp4");
});

test("maximum dimensions apply in either orientation, and compliant originals are left alone", () => {
  const path = "image.jpg";
  const job = prepare([path], "JPEG or PNG. Max dimensions: 800 × 600 px. Files under 2 MB.");
  const target = job!.options;
  assert.equal(target.width, 800);
  assert.equal(target.height, 600);
  const source: Source = {
    path,
    kind: "image",
    durationMs: 0,
    size: 800_000,
    picture: { index: 0, width: 1600, height: 900, fps: [1, 1] },
  };
  assert.ok(!alreadyMatches(source, target));
  const plan = engine.plan(source, target);
  assert.deepEqual([plan.width, plan.height], [800, 450]);
  const small = { ...source, picture: { ...source.picture!, width: 800, height: 450 } };
  assert.ok(alreadyMatches(small, target));
  assert.ok(!alreadyMatches({ ...small, size: 2e6 }, target));
  const portrait = engine.plan({ ...source, picture: { ...source.picture!, width: 900, height: 1600 } }, target);
  assert.deepEqual([portrait.width, portrait.height], [338, 600]);
});
