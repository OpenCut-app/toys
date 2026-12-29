import assert from "node:assert/strict";
import { test } from "node:test";
import { batchSize, selectionError, removeFile, remaining, uniquePaths, type Batch } from "../src/batch.ts";
import {
  type History,
  formatTitle,
  formatKeywords,
  encodingFor,
  parseTarget,
  readHistory,
  remember,
  settingsFor,
  type Source,
} from "../src/formats.ts";
import { selectionFor, makeJob } from "../src/targets.ts";
import { selectedFiles } from "../src/selection.ts";
import { readFile } from "node:fs/promises";
import { createEngine } from "../src/plan.ts";
import { installed } from "./installed.ts";

const wasm = await WebAssembly.compile(await readFile(new URL("../assets/convert.wasm", import.meta.url)));
const engine = createEngine(wasm, installed("libwebp", "mjpeg", "png", "libx264", "aac", "libmp3lame"));
const picture: Source = { path: "picture.png", kind: "image", durationMs: 0 };
const sound = { index: 0, sampleRate: 48000, channels: 2 };
const clip: Source = { path: "clip.mov", kind: "video", durationMs: 5000, sound };
const audio: Source = { path: "audio.wav", kind: "audio", durationMs: 5000, sound };

test("the launch selection takes precedence over files in another Explorer window", async () => {
  const paths = ["C:\\été [1].jpg", "C:\\二 & three.mov"];
  const selected = await selectedFiles(
    async () => paths.map((path) => ({ path })),
    async () => ["C:\\other.jpg"],
  );
  assert.deepEqual(selected, paths);
});

test("a missing Raycast selection falls back to Explorer, then to the manual picker", async () => {
  const unavailable = async () => {
    throw new Error("No focused file manager");
  };
  const explorer = async () => ["C:\\one.jpg", "C:\\two.jpg"];
  assert.deepEqual(await selectedFiles(unavailable, explorer), await explorer());
  assert.deepEqual(await selectedFiles(async () => [], explorer), await explorer());
  assert.deepEqual(await selectedFiles(unavailable, unavailable), []);
  assert.deepEqual(await selectedFiles(unavailable), []);
});

test("a background Explorer selection is ignored when the user launched from an unrelated app", async () => {
  const empty = async () => [];
  const fallback = async () => ["old.png"];
  const app = (path: string) => async () => ({ name: "", path });
  assert.deepEqual(await selectedFiles(empty, fallback, app("C:\\Windows\\notepad.exe")), []);
  assert.deepEqual(await selectedFiles(empty, fallback, app("C:\\Windows\\explorer.exe")), ["old.png"]);
  assert.deepEqual(await selectedFiles(empty, fallback, app("Raycast.exe")), ["old.png"]);
});

test("adding files already in the list preserves the order and avoids duplicate rows", () => {
  assert.deepEqual(uniquePaths(["one.mp4", "two.mp4", "one.mp4", "three.mp4", "two.mp4"]), [
    "one.mp4",
    "two.mp4",
    "three.mp4",
  ]);
  assert.equal(uniquePaths(["photo.jpg", "PHOTO.jpg"]).length, process.platform === "win32" ? 1 : 2);
});

function compatibleFormats(files: Source[], menu: typeof engine, history: History = {}) {
  return selectionFor(
    files.map((file) => file.path),
    menu,
    history,
    files,
  ).formats;
}

test("a mixed selection can only submit a format supported by every input", () => {
  const paths = [picture.path, clip.path, audio.path];
  const catalog = createEngine(wasm);
  const preview = selectionFor(paths, catalog);
  const files = [picture, clip, audio];
  assert.ok(preview.formats.every((format) => files.every((source) => catalog.outputs(source).has(format.id))));
  assert.equal(preview.formats[0].id, "mp4");
  const selection = selectionFor(paths, engine, {}, files);
  assert.equal(selection.count, 3);
  assert.equal(selection.formats[0].id, "mp4");
  assert.ok(selection.formats.every((format) => files.every((source) => engine.outputs(source).has(format.id))));
  assert.equal(makeJob(selection, {}, "mp3"), undefined);
  const job = makeJob(selection, {})!;
  assert.equal(job.options.format.id, "mp4");
  assert.deepEqual(job.paths, paths);
  assert.deepEqual(compatibleFormats([], engine), []);
  assert.ok(selectionError({ sources: [], rejected: [] }, engine, job.options));
});

test("deselection removes files from shared validation and the conversion", () => {
  const pictures: Source[] = Array.from({ length: 150 }, (_, i) => ({ ...picture, path: `${i}.jpg` }));
  const batch: Batch = { sources: [...pictures, clip], rejected: [{ source: "broken", error: "Unreadable" }] };
  const selected = ["0.jpg", clip.path, "broken"].reduce(removeFile, batch);
  const paths = selected.sources.map((source) => source.path);
  const selection = selectionFor(paths, engine, {}, selected.sources);
  assert.equal(selection.count, 149);
  assert.equal(selection.formats[0].id, "webp");
  const job = makeJob(selection, {}, "png")!;
  assert.deepEqual(job.paths, paths);
  assert.equal(job.options.format.id, "png");
  assert.match(selectionError(batch, engine, job.options)!, /broken/);
  assert.equal(selectionError(selected, engine, job.options), undefined);
});

test("a silent movie blocks audio conversion for the entire selection", () => {
  const silent = { ...clip, path: "silent.mp4", sound: undefined };
  const shared = compatibleFormats([clip, audio], engine);
  assert.equal(shared[0].id, "mp3");
  assert.ok(shared.some(({ id }) => id === "mp4"));
  const movies = compatibleFormats([clip, silent], engine);
  assert.ok(movies.some(({ id }) => id === "mp4"));
  assert.ok(movies.every((format) => format.kind !== "audio"));
  const paths = [audio.path, silent.path];
  const preview = selectionFor(paths, engine);
  const batch = { sources: [audio, silent], rejected: [] };
  const audioJob = makeJob(preview, {}, "mp3")!;
  assert.match(selectionError(batch, engine, audioJob.options)!, /silent.mp4 has no audio/);
  const verified = selectionFor(paths, engine, {}, batch.sources);
  assert.equal(makeJob(verified, {}, "mp3"), undefined);
  assert.equal(selectionError(batch, engine, makeJob(verified, {}, "mp4")!.options), undefined);
});

test("the menu only needs names, even for 150 files and no installed encoders", () => {
  const menu = createEngine(wasm, installed());
  const paths = Array.from({ length: 150 }, (_, i) => `not-on-disk/${i}.JPEG`);
  const formats = selectionFor(paths, menu).formats;
  assert.equal(formats[0].id, "webp");
  assert.ok(formats.every(({ kind, id }) => kind === "image" || kind === "video" || id === "txt"));
  assert.equal(selectionFor(["new.HEIC"], menu).formats[0].id, "jpg");
  assert.deepEqual(selectionFor([], menu).formats, []);
  assert.equal(selectionFor(["one.jpg", "two.mp4"], menu).count, 2);
  assert.ok(selectionFor(["unknown"], menu).formats.length);
});

test("video choices use extensions until conversion can check the audio stream", () => {
  const menu = createEngine(wasm);
  const formats = selectionFor(["first.MOV", "second.mp4"], menu).formats;
  assert.equal(formats[0].kind, "video");
  assert.ok(formats.some(({ id }) => id === "mp3"));
  assert.ok(formats.some(({ id }) => id === "gif"));
  const shared = selectionFor(["first.mov", "second.wav"], menu).formats;
  assert.ok(shared.length && shared.some(({ kind }) => kind === "audio"));
  const validated = compatibleFormats([clip, { ...clip, path: "silent.mp4", sound: undefined }], engine);
  assert.ok(validated.length && validated.every(({ kind }) => kind !== "audio"));
});

test("the visible titles are short and the list never plans a preview", () => {
  const noPlan = {
    ...engine,
    plan: () => {
      throw new Error("Browsing must not run a conversion plan");
    },
  };
  const titles = compatibleFormats([clip], noPlan).map(formatTitle);
  assert.ok(titles.includes("MP3") && titles.includes("MOV"));
  assert.ok(titles.every((title) => !title.includes(" ")));
  assert.equal(compatibleFormats([picture], noPlan).map(formatTitle)[0], "WebP");
  assert.notEqual(compatibleFormats([{ ...picture, path: "input.webp" }], noPlan)[0].id, "webp");
});

test("Blood filters missing codecs, including the soundtrack only when the input has sound", () => {
  const videoOnly = createEngine(wasm, installed("libx264"));
  assert.equal(videoOnly.outputs(clip).size, 0);
  assert.equal(videoOnly.outputs({ ...clip, sound: undefined }).has("mp4"), true);
  assert.equal(createEngine(wasm, installed()).outputs(picture).size, 0);
});

test("the verified picker and the planner require the chosen codec for every stream", () => {
  const restricted = createEngine(wasm, installed("libx265", "prores_ks", "aac"));
  const movie = { ...clip, picture: { index: 0, width: 640, height: 360, fps: [30, 1] as [number, number] } };
  const silent = { ...movie, path: "silent.mp4", sound: undefined };
  const menu = selectionFor([movie.path, silent.path], restricted, {}, [movie, silent]);
  const job = makeJob(menu, {}, "mp4")!;
  assert.deepEqual(
    job.options.format.encodings.map((e) => e.codec),
    ["hevc"],
  );
  assert.equal(encodingFor(job.options).codec, "hevc");
  assert.equal(restricted.plan(movie, job.options).job?.video?.codec, "hevc");
  assert.equal(makeJob(menu, {}, "mov"), undefined);
  const silentOnly = selectionFor([silent.path], restricted, {}, [silent]);
  assert.equal(makeJob(silentOnly, {}, "mov")!.options.encoding, "prores");
  const mp4 = restricted.catalog.find((f) => f.id === "mp4")!;
  const h264 = settingsFor(mp4, {});
  assert.throws(() => restricted.plan(movie, h264), /installed codecs/);
  assert.match(selectionError({ sources: [movie], rejected: [] }, restricted, h264)!, /MP4 \(H\.264\)/);
  assert.throws(() => restricted.plan(movie, { ...h264, encoding: "prores" }), /supported encoding/);
});

test("a partial run keeps unconverted, failed and unreadable files without offering completed files again", () => {
  const batch: Batch = { sources: [clip, picture, audio], rejected: [{ source: "bad", error: "Unreadable" }] };
  const rest = remaining(batch, [
    { source: clip.path, output: { path: "done.mp3", size: 10 } },
    { source: audio.path, error: "no space" },
  ]);
  assert.deepEqual(rest, { sources: [picture, audio], rejected: batch.rejected });
  assert.equal(batchSize(batch), 4);
  assert.equal(batchSize(rest), 3);
});

test("corrupt preference data does not block launch or supply invalid settings", () => {
  assert.deepEqual(readHistory("{", engine.catalog), {});
  assert.deepEqual(readHistory('{"jpg":{"quality":-1},"mp4":false}', engine.catalog), {});
});

test("the native dropdown indexes extensions, aliases, media types and hidden names", () => {
  const keywords = (id: string) => formatKeywords(engine.catalog.find((format) => format.id === id)!);
  assert.ok(keywords("jpg").includes("jpeg"));
  assert.ok(keywords("jpg").includes(".jpeg"));
  assert.ok(keywords("png").includes(".png"));
  assert.ok(keywords("mov").includes("QuickTime Movie"));
  assert.ok(keywords("mp4").includes("video"));
  assert.ok(keywords("mp3").includes("audio"));
  assert.ok(!keywords("mp3").includes("video"));
  assert.ok(keywords("mp4").includes("hevc"));
  assert.ok(keywords("mov").includes("prores"));
  assert.ok(keywords("m4a").includes("alac"));
  assert.ok(keywords("wav").includes("32-bit float"));
  for (const id of ["txt", "docx", "m4a", "mp4", "mov", "wav", "ogg"])
    assert.ok(
      !keywords(id).some((term) =>
        /^\.(?:word|transcript|ocr|transcribe|text|alac|hevc|av1|prores|wav24|wav32|vorbis)$/i.test(term),
      ),
    );
});

test("the names of products and operations stay searchable without becoming output aliases", () => {
  const menu = createEngine(wasm);
  const text = parseTarget(menu.catalog, "text").format!;
  assert.equal(text.id, "txt");
  assert.match(formatKeywords(text).join(" "), /OCR Transcript Transcribe/);
  const docx = parseTarget(menu.catalog, "docx").format!;
  assert.equal(formatTitle(docx), "DOCX");
  assert.match(formatKeywords(docx).join(" "), /Microsoft Word/);
  for (const word of ["word", "ocr", "transcribe", "transcript", "vorbis"])
    assert.throws(() => parseTarget(menu.catalog, word), /Unknown output format/);
});

test("usage moves compatible formats up the list but never includes ineligible ones", () => {
  const jpg = engine.catalog.find((item) => item.id === "jpg")!;
  const history = remember({}, settingsFor(jpg, {}));
  assert.equal(compatibleFormats([picture], engine, history)[0].id, "jpg");
  assert.ok(!compatibleFormats([audio], engine, history).includes(jpg));
});
