import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { after, before, test } from "node:test";
import { promisify } from "node:util";
import {
  alreadyMatches,
  convertedSources,
  convertFiles,
  inspectFiles,
  selectionError,
  remaining,
  removeFile,
  uniquePaths,
} from "../src/batch.ts";
import { selectionFor, makeJob, learn } from "../src/targets.ts";
import { convert } from "../src/encode.ts";
import { encodingFor, outputExtension, parseTarget, remember, settingsFor } from "../src/formats.ts";
import { createEngine } from "../src/plan.ts";
import { findTools, inspect } from "../src/probe.ts";
import { executables } from "./installed.ts";

const tools = await findTools();
const { ffmpeg, ffprobe } = executables(tools);
const engine = createEngine(
  await WebAssembly.compile(await readFile(new URL("../assets/convert.wasm", import.meta.url))),
  tools.offer,
);
const planner = engine.plan;
const directory = await mkdtemp(join(tmpdir(), "opencut test-"));
const photo = join(directory, "été (original).png");
const movie = join(directory, "test.mkv");
const silent = join(directory, "silent.mp4");
const signal = new AbortController().signal;
const run = promisify(execFile);

async function generate(...args: string[]) {
  await run(ffmpeg, ["-nostdin", "-v", "error", "-filter_threads", "1", ...args], { windowsHide: true });
}

before(async () => {
  await generate("-f", "lavfi", "-i", "testsrc=size=2048x1536", "-threads", "1", "-frames:v", "1", photo);
  await generate(
    "-f",
    "lavfi",
    "-i",
    "testsrc2=size=640x360:rate=24:duration=4",
    "-f",
    "lavfi",
    "-i",
    "sine=frequency=440:duration=4",
    "-c:v",
    "libx264",
    "-threads",
    "1",
    "-preset",
    "ultrafast",
    "-c:a",
    "pcm_s16le",
    movie,
  );
  await generate("-i", movie, "-c:v", "copy", "-an", silent);
});

after(async () => rm(directory, { recursive: true, force: true }));

function options(text: string) {
  const { format, ...overrides } = parseTarget(engine.catalog, text);
  assert.ok(format);
  return { ...settingsFor(format, {}), ...overrides };
}

test("a shortcut cannot silently discard a constraint", () => {
  assert.equal(parseTarget(engine.catalog, "jpg 10mb").maxBytes, 10_000_000);
  assert.throws(() => parseTarget(engine.catalog, "svg 10mb"));
  assert.throws(() => parseTarget(engine.catalog, "mp3 720p"));
  assert.throws(() => parseTarget(engine.catalog, "mp4 4mb 8mb"));
  assert.throws(() => parseTarget(engine.catalog, "webp 0p"));
  assert.throws(() => parseTarget(engine.catalog, "webp copy", 2));
  assert.throws(() => parseTarget(engine.catalog, "nonexistent"));
  assert.throws(() => parseTarget(engine.catalog, "copy text"));
  for (const text of [
    "MP4 HEVC 1mb",
    "MP4 AV1 2mb",
    "MOV ProRes 1mb",
    "M4A ALAC 1mb",
    "WAV 24-bit 1mb",
    "MOV AV1",
    "WAV 32-bit integer",
  ])
    assert.throws(() => parseTarget(engine.catalog, text), text);
});

test("direct codec and precision shortcuts select a container and respect its encoding controls", () => {
  for (const [id, codec, names] of [
    ["mp4", "hevc", ["hevc", "h265", "MP4 H.265", "MP4 HEVC"]],
    ["mp4", "av1", ["av1", "MP4 AV1"]],
    ["mov", "prores", ["prores", "MOV ProRes"]],
    ["m4a", "alac", ["alac", "M4A ALAC"]],
    ["wav", "pcm_s24le", ["wav24", "WAV 24-bit", "WAV 24-bit integer"]],
    ["wav", "pcm_f32le", ["wav32", "WAV Float", "WAV 32-bit float"]],
  ] as const) {
    for (const name of names) {
      const target = options(name);
      assert.equal(target.format.id, id, name);
      assert.equal(outputExtension(target), id, name);
      assert.equal(encodingFor(target).codec, codec, name);
      assert.equal(encodingFor(target).size_limit, false);
    }
  }
  for (const name of ["mov prores", "m4a alac", "wav", "wav 24-bit", "wav float"])
    assert.equal(encodingFor(options(name)).fixed_quality, true, name);
  for (const name of ["MP4", "MOV", "M4A", "M4B", "M4R", "M4V", "OGA"])
    assert.equal(options(name + " 1mb").maxBytes, 1_000_000);
  assert.equal(options("JPEG XL").format.id, "jxl");
  assert.equal(options("JPEG 2000").format.id, "jp2");
});

test("real media files preserve the requested stream encoding and filename", async (t) => {
  const source = await inspect(tools, movie);
  for (const [name, suffix, codec, soundtrack] of [
    ["MP4 HEVC 90p", "mp4", "hevc", "aac"],
    ["MP4 AV1 90p", "mp4", "av1", "aac"],
    ["MOV ProRes 90p", "mov", "prores", "pcm_s16le"],
    ["M4V 90p", "m4v", "h264", "aac"],
    ["WMV 90p", "wmv", "wmv2", "wmav2"],
    ["ASF 90p", "asf", "wmv2", "wmav2"],
    ["M4A ALAC", "m4a", "alac"],
    ["M4B", "m4b", "aac"],
    ["M4R", "m4r", "aac"],
    ["Ogg", "ogg", "vorbis"],
    ["OGA", "oga", "vorbis"],
    ["WAV", "wav", "pcm_s16le"],
    ["WAV 24-bit", "wav", "pcm_s24le"],
    ["WAV Float", "wav", "pcm_f32le"],
    ["JFIF 90p", "jfif", "jpeg"],
  ]) {
    const target = options(name);
    if (!engine.supports(source, target)) {
      t.diagnostic("Encoder unavailable for " + name);
      continue;
    }
    const output = await convert(tools, planner, source, target, signal);
    assert.ok(output.path.endsWith("." + suffix), output.path);
    const saved = await inspect(tools, output.path);
    assert.equal(saved.codec, codec, name);
    if (soundtrack) assert.equal(saved.sound?.codec, soundtrack, name);
    if (suffix === "jfif") assert.ok((await readFile(output.path)).subarray(0, 64).includes(Buffer.from("JFIF\0")));
    assert.ok(alreadyMatches(saved, target), name);
    if (suffix !== target.format.id) assert.ok(!alreadyMatches(saved, options(target.format.id)), name);
  }
});

test("format aliases, spaced file sizes and encoder settings come from the packaged Blood module", async () => {
  assert.equal(parseTarget(engine.catalog, ".jpeg").format?.id, "jpg");
  assert.equal(parseTarget(engine.catalog, "mp4 0.1 MB").maxBytes, 100000);
  const clip = await inspect(tools, movie);
  const mp4 = planner(clip, options("mp4 720p"));
  assert.equal(mp4.job?.video?.codec, "h264");
  assert.equal(mp4.job?.audio?.codec, "aac");
  const mute = await inspect(tools, silent);
  assert.equal(planner(mute, options("mp4")).job?.audio, null);
  assert.throws(() => planner(mute, options("mp3")), /Cannot convert/);
});

test("the next job remembers quality and folder by format but starts without size limits or copying", () => {
  const pictureFolder = join(directory, "pictures");
  const pictures = remember(
    {},
    {
      ...options("jpg 1080p copy"),
      quality: 95,
      location: "custom",
      folder: pictureFolder,
    },
  );
  const history = remember(pictures, { ...options("mp4 1mb"), quality: 60 });
  const jpeg = settingsFor(options("jpg").format, history);
  const mp4 = settingsFor(options("mp4").format, history);
  assert.equal(jpeg.quality, 95);
  assert.equal(jpeg.folder, pictureFolder);
  assert.equal(mp4.quality, 60);
  assert.equal(mp4.location, "source");
  assert.equal(mp4.folder, undefined);
  assert.equal(jpeg.height, undefined);
  assert.equal(jpeg.copy, undefined);
  assert.equal(mp4.maxBytes, undefined);
});

test("unreadable inputs block a submission, and repeated paths convert once after correction", async () => {
  const broken = join(directory, "broken.jpg");
  await writeFile(broken, "not an image");
  const batch = await inspectFiles(tools, [broken, photo, photo], signal, () => {});
  const target = options("png");
  assert.match(selectionError(batch, engine, target)!, /broken.jpg/);
  const corrected = removeFile(batch, broken);
  assert.equal(selectionError(corrected, engine, target), undefined);
  const results = await convertFiles(tools, planner, corrected, options("png"), signal, () => {});
  assert.equal(results.length, 1);
  assert.ok(results[0].skipped);
  assert.deepEqual(remaining(corrected, results).sources, []);
  const saved = (await convertFiles(tools, planner, corrected, options("png 768p"), signal, () => {}))[0].output;
  assert.ok(saved && saved.path !== photo);
  assert.equal((await inspect(tools, saved.path)).picture?.width, 1024);
});

test("valid output choices depend on every stream, even when a favorite would rank first", async () => {
  const video = await inspect(tools, movie);
  const mute = await inspect(tools, silent);
  const history = remember({}, options("mp3"));
  const favorite = selectionFor([video.path], engine, history, [video]).formats;
  assert.equal(favorite[0].kind, "video");
  const mixed = selectionFor([mute.path, video.path], engine, history, [mute, video]).formats;
  assert.ok(mixed.length && mixed.every((format) => format.kind !== "audio"));
  assert.ok(engine.outputs(mute).has("mp4"));
  assert.ok(!engine.outputs(mute).has("mp3"));
  assert.ok(engine.outputs(video).has("mp3"));
});

test("only the final selection is inspected and each file appears once", async () => {
  const picked = uniquePaths([photo, movie, movie]);
  const finalPaths = uniquePaths([...picked.filter((file) => file !== photo), silent, movie]);
  const ready = await inspectFiles(tools, finalPaths, signal, () => {});
  assert.deepEqual(
    ready.sources.map((file) => file.path),
    [movie, silent],
  );
  const restored = uniquePaths([...finalPaths, photo, photo]);
  assert.deepEqual(restored, [movie, silent, photo]);
});

test("two simultaneous conversions publish complete, distinct files beside the original", async () => {
  const previous = join(directory, "été (original).webp");
  await writeFile(previous, "keep this file");
  const input = await inspect(tools, photo);
  const original = await readFile(photo);
  const save = () => convert(tools, planner, input, options("webp"), signal);
  const results = await Promise.all([save(), save()]);
  assert.notEqual(results[0].path, results[1].path);
  for (const result of results) {
    const file = await readFile(result.path);
    assert.equal(file.toString("ascii", 8, 12), "WEBP");
  }
  assert.equal(await readFile(previous, "utf8"), "keep this file");
  assert.deepEqual(await readFile(photo), original);
});

test("JPEG height preserves aspect and never upscales or replaces a same-format source", async () => {
  const input = await inspect(tools, photo);
  const jpg = await convert(tools, planner, input, options("JPEG 1080p"), signal);
  const small = await inspect(tools, jpg.path);
  assert.equal(small.picture?.height, 1080);
  assert.equal(small.picture?.width, 1440);
  const same = await convert(tools, planner, small, options("jpg 2160p"), signal);
  assert.notEqual(same.path, jpg.path);
  assert.equal((await inspect(tools, same.path)).picture?.height, 1080);
});

test("MP3 extracts the full soundtrack and no video", async () => {
  const video = await inspect(tools, movie);
  const result = await convert(tools, planner, video, options("mp3"), signal);
  const audio = await inspect(tools, result.path);
  assert.equal(audio.kind, "audio");
  assert.ok(Math.abs(audio.durationMs - 4000) < 100);
});

test("the size budget covers the whole movie including audio, without truncating it", async () => {
  const video = await inspect(tools, movie);
  const target = options("mp4 0.18mb");
  assert.ok(planner(video, target).estimated_bytes <= 180000);
  const output = await convert(tools, planner, video, target, signal);
  assert.ok(output.size <= 180000);
  const saved = await inspect(tools, output.path);
  assert.ok(saved.sound);
  assert.equal(saved.kind, "video");
  assert.ok(Math.abs(saved.durationMs - 4000) < 100);
});

test("an impossible size or cancellation leaves no partial output", async () => {
  const video = await inspect(tools, movie);
  const before = (await readdir(directory)).sort();
  await assert.rejects(convert(tools, planner, video, options("mp4 1kb"), signal), /too small/);
  const stop = new AbortController();
  await assert.rejects(
    convert(tools, planner, video, options("mp4"), stop.signal, () => stop.abort()),
    { name: "AbortError" },
  );
  assert.deepEqual((await readdir(directory)).sort(), before);
});

test("one GIF destination produces a resized still and a full-duration looping animation", async () => {
  const batch = await inspectFiles(tools, [photo, movie], signal, () => {});
  const target = options("gif 180p");
  assert.equal(selectionError(batch, engine, target), undefined);
  const results = await convertFiles(tools, planner, batch, target, signal, () => {});
  assert.deepEqual(
    results.map((result) => result.source),
    [photo, movie],
  );
  for (const result of results) assert.ok(result.output, result.error ?? "Missing output");
  const image = await inspect(tools, results[0].output!.path);
  assert.equal(image.picture?.height, 180);
  const animation = results[1].output!.path;
  const gif = await inspect(tools, animation);
  assert.equal(gif.kind, "video");
  assert.equal(gif.picture?.height, 180);
  assert.ok(Math.abs(gif.durationMs - 4000) < 100);
  const data = await readFile(animation);
  assert.ok(data.includes(Buffer.from("NETSCAPE2.0")));
  const { stdout } = await run(
    ffprobe,
    ["-v", "error", "-count_frames", "-show_entries", "stream=nb_read_frames", "-of", "csv=p=0", animation],
    { windowsHide: true },
  );
  assert.equal(Number(stdout.trim()), 80);
});

test("photo workers preserve selection order, including a failure between successes", async () => {
  const folder = await mkdtemp(join(directory, "shots-"));
  const names = ["D", "M", "B", "A", "Z", "C", "T"];
  const paths = names.map((name) => join(folder, name + ".png"));
  await Promise.all(paths.map((path) => copyFile(photo, path)));
  const batch = await inspectFiles(tools, paths, signal, () => {});
  assert.deepEqual(
    batch.sources.map((file) => file.path),
    paths,
  );
  await rm(paths[2]);
  const results = await convertFiles(tools, planner, batch, options("webp 96p"), signal, () => {});
  assert.deepEqual(
    results.map((result) => result.source),
    paths,
  );
  assert.ok(results[2].error);
  assert.equal(results.filter((result) => result.output).length, paths.length - 1);
  assert.deepEqual(remaining(batch, results).sources, [batch.sources[2]]);
  assert.ok(!(await readdir(folder)).some((name) => name.startsWith(".opencut-")));
});

test("cancelling an ordered batch and resuming cannot duplicate a completed output", async () => {
  const folder = await mkdtemp(join(directory, "same names-"));
  const paths = await Promise.all(
    ["first", "second", "third"].map(async (name) => {
      const dir = join(folder, name);
      await mkdir(dir);
      const path = join(dir, "photo.png");
      await copyFile(photo, path);
      return path;
    }),
  );
  const target = { ...options("webp 96p"), location: "custom" as const, folder };
  const batch = await inspectFiles(tools, paths, signal, () => {});
  const controller = new AbortController();
  const first = await convertFiles(tools, planner, batch, target, controller.signal, ({ title }) => {
    if (title.startsWith("Converting 2 ")) controller.abort();
  });
  assert.equal(first.length, 1);
  assert.equal(first[0].source, paths[0]);
  const rest = await convertFiles(tools, planner, remaining(batch, first), target, signal, () => {});
  assert.deepEqual(
    [...first, ...rest].map((r) => basename(r.output!.path)),
    ["photo.webp", "photo (2).webp", "photo (3).webp"],
  );
  assert.deepEqual(
    rest.map((result) => result.source),
    paths.slice(1),
  );
  assert.ok(!(await readdir(folder)).some((name) => name.startsWith(".opencut-")));
});

test("motion survives converting an animation back to MP4", async () => {
  const clip = await inspect(tools, movie);
  for (const id of ["webp", "apng", "avif"]) {
    if (!engine.outputs(clip).has(id)) continue;
    const animated = await convert(tools, planner, clip, options(id + " 90p"), signal);
    if (id === "apng") {
      const data = await readFile(animated.path);
      for (const chunk of ["acTL", "fcTL", "fdAT"]) assert.ok(data.includes(Buffer.from(chunk)), chunk);
    }
    const input = await inspect(tools, animated.path);
    assert.equal(input.kind, "video", id);
    assert.ok(Math.abs(input.durationMs - 4000) < 100, id);
    const result = await convert(tools, planner, input, options("mp4"), signal);
    const reopened = await inspect(tools, result.path);
    assert.ok(Math.abs(reopened.durationMs - 4000) < 100, id);
    assert.equal(reopened.picture?.height, 90, id);
  }
});

test("APNG requires motion in every source and never publishes a one-frame PNG", async () => {
  const picture = await inspect(tools, photo);
  const clip = await inspect(tools, movie);
  const target = options("apng");
  assert.ok(engine.outputs(picture).has("png"));
  assert.ok(!engine.outputs(picture).has("apng"));
  assert.throws(() => planner(picture, target));
  const batch = { sources: [clip, picture], rejected: [] };
  assert.match(selectionError(batch, engine, target)!, /APNG/);
  assert.equal(makeJob(selectionFor([movie, photo], engine, {}, batch.sources), {}, "apng"), undefined);
  const single = join(directory, "one-frame.mp4");
  await generate("-f", "lavfi", "-i", "testsrc2=size=128x72", "-frames:v", "1", "-c:v", "libx264", single);
  const input = await inspect(tools, single);
  assert.equal(input.kind, "video");
  const before = (await readdir(directory)).sort();
  await assert.rejects(convert(tools, planner, input, target, signal), /multiple frames/);
  assert.deepEqual((await readdir(directory)).sort(), before);
});

test("SVG paths, a Photoshop composite and a PDF can be read after saving", async () => {
  const input = await inspect(tools, photo);
  for (const id of ["svg", "psd", "pdf"]) {
    const first = await convert(tools, planner, input, options(id + " 96p"), signal);
    if (id === "svg") {
      const vector = await readFile(first.path, "utf8");
      assert.match(vector, /<path/);
      assert.doesNotMatch(vector, /<image/);
    }
    const source = await inspect(tools, first.path);
    const saved = await convert(tools, planner, source, options("png 96p"), signal);
    const reopened = await inspect(tools, saved.path);
    assert.equal(reopened.picture?.width, 128, id);
    assert.equal(reopened.picture?.height, 96, id);
  }
});

test("a multipage PDF produces a new folder per run, with every page in order", async () => {
  const { PDFDocument } = await import("pdf-lib");
  const document = await PDFDocument.create();
  document.addPage([180, 240]);
  document.addPage([240, 180]);
  const path = join(directory, "pages.pdf");
  await writeFile(path, await document.save());
  const source = await inspect(tools, path);
  assert.ok(alreadyMatches(source, { ...options("pdf"), width: 480 }));
  assert.ok(!alreadyMatches(source, { ...options("pdf"), width: 400 })); // Only page two is wider.
  const a = await convert(tools, planner, source, options("png"), signal);
  const b = await convert(tools, planner, source, options("png"), signal);
  assert.notEqual(a.path, b.path);
  assert.equal(a.pageCount, 2);
  const pages = await readdir(a.path);
  assert.deepEqual(pages, ["pages - 1.png", "pages - 2.png"]);
  const widths = await Promise.all(
    pages.map(async (page) => (await inspect(tools, join(a.path, page))).picture?.width),
  );
  assert.deepEqual(widths, [360, 480]);
});

test("a still becomes a five-second clip, audio becomes a waveform with sound", async () => {
  const still = await inspect(tools, photo);
  const mp4 = await convert(tools, planner, still, options("mp4 96p"), signal);
  assert.equal((await inspect(tools, mp4.path)).durationMs, 5000);
  const track = await convert(tools, planner, await inspect(tools, movie), options("wav"), signal);
  const wave = await convert(
    tools,
    planner,
    await inspect(tools, track.path),
    options("mp4 180p"),
    AbortSignal.timeout(10000),
  );
  const result = await inspect(tools, wave.path);
  assert.ok(result.sound);
  assert.equal(result.picture?.height, 180);
  assert.ok(Math.abs(result.durationMs - 4000) < 120);
});

test("timed subtitle text can be converted without audio or video", async () => {
  const path = join(directory, "captions.srt");
  await writeFile(path, "1\n00:00:00,000 --> 00:00:01,000\nHello there\n");
  const source = await inspect(tools, path);
  assert.equal(source.kind, "subtitle");
  const result = await convert(tools, planner, source, options("vtt"), signal);
  const text = await readFile(result.path, "utf8");
  assert.match(text, /WEBVTT/);
  assert.match(text, /Hello there/);
});

test("legacy SSA cues produce a modern ASS script even when the input filename is misleading", async () => {
  const path = join(directory, "legacy.ass");
  await writeFile(
    path,
    [
      "[Script Info]",
      "ScriptType: v4.00",
      "",
      "[V4 Styles]",
      "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, TertiaryColour, BackColour, Bold, Italic, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, AlphaLevel, Encoding",
      "Style: Default,Arial,20,16777215,16777215,16777215,0,-1,0,1,1,1,2,10,10,10,0,1",
      "",
      "[Events]",
      "Format: Marked, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
      "Dialogue: Marked=0,0:00:01.00,0:00:02.00,Default,,0,0,0,,Sample text",
      "",
    ].join("\n"),
  );
  const source = await inspect(tools, path);
  const target = options("ass");
  assert.equal(source.codec, "ssa");
  assert.ok(!alreadyMatches(source, target));
  const output = await convert(tools, planner, source, target, signal);
  const script = await readFile(output.path, "utf8");
  assert.match(script, /^ScriptType: v4\.00\+\s*$/m);
  assert.match(script, /\[V4\+ Styles\]/);
  assert.match(script, /Dialogue: 0,0:00:01\.00,0:00:02\.00,.*Sample text/);
  assert.ok(alreadyMatches(await inspect(tools, output.path), target));
});

test("one PDF follows selection order across folders and has one budget for the complete document", async () => {
  const { PDFDocument } = await import("pdf-lib");
  const dir = await mkdtemp(join(directory, "documents-"));
  const other = join(dir, "subdir");
  await mkdir(other);
  const pictures = [join(dir, "z.png"), join(other, "a.jpg"), join(dir, "b.png")];
  const sizes = [
    [480, 640],
    [640, 480],
    [512, 512],
  ];
  for (const [index, path] of pictures.entries()) {
    await generate("-f", "lavfi", "-i", "testsrc2=size=" + sizes[index].join("x"), "-frames:v", "1", path);
  }
  await writeFile(join(dir, "z.pdf"), "existing");
  const batch = await inspectFiles(tools, pictures, signal, () => {});
  const first = await convertFiles(tools, planner, batch, options("pdf"), signal, () => {});
  assert.equal(first.length, 1);
  const document = first[0].output;
  assert.ok(document, first[0].error ?? "Missing PDF");
  assert.equal(document.path, join(dir, "z (2).pdf"));
  assert.equal(document.folder, undefined);
  assert.equal(document.pageCount, 3);
  assert.equal(await readFile(join(dir, "z.pdf"), "utf8"), "existing");
  assert.deepEqual([...convertedSources(first)], pictures);
  assert.equal(remaining(batch, first).sources.length, 0);
  const pdf = await PDFDocument.load(await readFile(document.path));
  assert.deepEqual(
    pdf.getPages().map((p) => [p.getWidth(), p.getHeight()]),
    sizes,
  );
  const capped = await convert(tools, planner, batch.sources, options("pdf 18kb"), signal);
  assert.ok(capped.size <= 18000, String(capped.size));
  assert.equal((await PDFDocument.load(await readFile(capped.path))).getPageCount(), 3);
  assert.deepEqual(await readdir(other), ["a.jpg"]);
  assert.ok(!(await readdir(dir)).some((name) => name.startsWith(".opencut-")));
});

test("one PDF includes existing documents in order, preserving untouched pages and their text", async () => {
  const { PDFDocument } = await import("pdf-lib");
  const dir = await mkdtemp(join(directory, "combined-"));
  const paths = [join(dir, "last.pdf"), join(dir, "first.pdf")];
  const originals = [];
  for (const [index, path] of paths.entries()) {
    const pdf = await PDFDocument.create();
    for (const width of index ? [250] : [300, 350]) {
      pdf.addPage([width, 180]).drawText(`Page ${width}`, { x: 30, y: 80, size: 15 });
    }
    const bytes = Buffer.from(await pdf.save());
    originals.push(bytes);
    await writeFile(path, bytes);
  }
  const batch = await inspectFiles(tools, paths, signal, () => {});
  const selection = selectionFor(paths, engine, {}, batch.sources);
  const target = options("pdf copy");
  assert.equal(parseTarget(engine.catalog, "pdf copy", 2).copy, true);
  assert.equal(makeJob(selection, {}, "pdf", { pdf: target })?.options.copy, true);
  assert.equal(selectionError(batch, engine, target), undefined);
  const single = removeFile(batch, paths[1]);
  assert.deepEqual(await convertFiles(tools, planner, single, target, signal, () => {}), [
    { source: paths[0], skipped: true },
  ]);
  const results = await convertFiles(tools, planner, batch, target, signal, () => {});
  assert.equal(results.length, 1);
  const output = results[0].output;
  assert.ok(output, results[0].error ?? "Missing combined PDF");
  assert.equal(output.path, join(dir, "last (2).pdf"));
  assert.equal(output.pageCount, 3);
  assert.deepEqual([...convertedSources(results)], paths);
  assert.deepEqual(remaining(batch, results).sources, []);
  const merged = await inspect(tools, output.path);
  const text = await convert(tools, planner, merged, options("txt"), signal);
  assert.match(await readFile(text.path, "utf8"), /Page 300\s+Page 350\s+Page 250/);

  const mixed = await inspectFiles(tools, [paths[1], photo, paths[0]], signal, () => {});
  const [result] = await convertFiles(tools, planner, mixed, target, signal, () => {});
  assert.ok(result.output, result.error ?? "Missing PDF with images");
  const pdf = await PDFDocument.load(await readFile(result.output.path));
  assert.deepEqual(
    pdf.getPages().map((p) => p.getWidth()),
    [250, 2048, 300, 350],
  );
  assert.deepEqual(result.inputs, [paths[1], photo, paths[0]]);
  const resized = await convert(tools, planner, batch.sources, options("pdf 100p 50kb"), signal);
  assert.ok(resized.size <= 50_000);
  const small = await PDFDocument.load(await readFile(resized.path));
  assert.deepEqual(
    small.getPages().map((p) => p.getHeight()),
    [100, 100, 100],
  );
  for (const [index, path] of paths.entries()) assert.deepEqual(await readFile(path), originals[index]);
});

test("cancelling or failing on a later photo leaves the entire document pending", async () => {
  const dir = await mkdtemp(join(directory, "atomic-"));
  const paths = ["1.png", "2.png"].map((name) => join(dir, name));
  await Promise.all(paths.map((path) => copyFile(photo, path)));
  const batch = await inspectFiles(tools, paths, signal, () => {});
  const stop = new AbortController();
  const stopped = await convertFiles(tools, planner, batch, options("pdf 128p"), stop.signal, ({ detail }) => {
    if (detail.includes("50%")) stop.abort();
  });
  assert.equal(stop.signal.aborted, true);
  assert.deepEqual(remaining(batch, stopped), batch);
  assert.deepEqual((await readdir(dir)).sort(), ["1.png", "2.png"]);
  await rm(paths[1]);
  const failed = await convertFiles(tools, planner, batch, options("pdf 128p"), signal, () => {});
  assert.ok(failed[0].error);
  assert.deepEqual(remaining(batch, failed), batch);
  assert.deepEqual(await readdir(dir), ["1.png"]);
});

test("JPEG aliases and unchanged same-format files are skipped, needed edits still encode", async () => {
  const dir = await mkdtemp(join(directory, "unchanged-"));
  const jpeg = join(dir, "already.JPEG");
  await generate("-i", photo, "-frames:v", "1", jpeg);
  const before = await readFile(jpeg);
  const batch = await inspectFiles(tools, [jpeg, photo], signal, () => {});
  const source = batch.sources[0];
  const target = options("jpg");
  const results = await convertFiles(tools, planner, batch, target, signal, () => {});
  assert.equal(results[0].skipped, true);
  assert.ok(results[1].output);
  assert.deepEqual([...convertedSources(results)], [photo]);
  assert.deepEqual(remaining(batch, results).sources, []);
  assert.deepEqual(await readdir(dir), ["already.JPEG"]);
  assert.deepEqual(await readFile(jpeg), before);
  assert.ok(alreadyMatches(source, { ...target, maxBytes: before.length }));
  assert.ok(!alreadyMatches(source, { ...target, maxBytes: before.length - 1 }));
  assert.ok(!alreadyMatches(source, { ...target, height: 400 }));
  assert.ok(!alreadyMatches(source, { ...target, reencode: true, quality: 60 }));
  assert.ok(!alreadyMatches(source, { ...target, location: "custom", folder: directory }));
  assert.ok(!alreadyMatches({ ...source, path: "s.jfif" }, target));
  assert.ok(!alreadyMatches({ ...source, codec: "png" }, target));
  assert.ok(!alreadyMatches(await inspect(tools, silent), options("mp4 hevc")));
  const done = await convertFiles(
    tools,
    () => {
      throw new Error("Unnecessary encode");
    },
    { sources: [source], rejected: [] },
    target,
    signal,
    () => {},
  );
  assert.deepEqual(done, [{ source: jpeg, skipped: true }]);
  const menu = selectionFor([jpeg], engine, {}, [source]);
  const exact = makeJob(menu, {}, "jpg", { jpg: options(".jpg") })!;
  assert.ok(!alreadyMatches(source, exact.options));
  const duplicate = await convertFiles(
    tools,
    () => {
      throw new Error("Unnecessary re-encoding");
    },
    { sources: [source], rejected: [] },
    exact.options,
    signal,
    () => {},
  );
  const path = duplicate[0].output?.path;
  assert.equal(path, join(dir, "already.jpg"));
  assert.deepEqual(await readFile(path), before);
  await writeFile(path, "edited copy");
  assert.deepEqual(await readFile(jpeg), before);
});

test("video stills avoid a black intro, including when seeking in longer clips", async () => {
  for (const duration of [3, 24]) {
    const path = join(directory, "lead-" + duration + ".mp4");
    await generate(
      "-f",
      "lavfi",
      "-i",
      "testsrc2=size=128x96:rate=12:duration=" + duration,
      "-vf",
      "drawbox=color=black:t=fill:enable='lt(t," + duration * 0.4 + ")+gt(t," + duration * 0.8 + ")'",
      "-c:v",
      "libx264",
      "-threads",
      "1",
      path,
    );
    const input = await inspect(tools, path);
    const result = await convert(tools, planner, input, options("png"), signal);
    const { stdout } = await run(
      ffmpeg,
      ["-v", "error", "-i", result.path, "-vf", "format=gray", "-f", "rawvideo", "pipe:1"],
      { windowsHide: true, encoding: "buffer" },
    );
    assert.equal(stdout.length, 128 * 96);
    assert.ok(stdout.filter((p) => p > 50).length > 3000, "the encoder saved the black leader");
  }
});

test("JPEG, PNG and audio caps are enforced on the real encoded bytes", async () => {
  const input = await inspect(tools, photo);
  for (const format of ["jpg", "png", "webp"]) {
    const target = options(format + " 9kb");
    const result = await convert(tools, planner, input, target, signal);
    assert.ok(result.size <= 9000, format + " " + result.size);
    const saved = await inspect(tools, result.path);
    assert.ok(saved.picture!.height > 20);
    assert.ok(Math.abs(saved.picture!.width / saved.picture!.height - 4 / 3) < 0.02);
  }
  const clip = await inspect(tools, movie);
  const result = await convert(tools, planner, clip, options("mp3 30kb"), signal);
  assert.ok(result.size <= 30000);
  assert.ok(Math.abs((await inspect(tools, result.path)).durationMs - 4000) < 100);
  const before = (await readdir(directory)).sort();
  await assert.rejects(convert(tools, planner, input, options("jpg 0.1kb"), signal), /fit/);
  assert.deepEqual((await readdir(directory)).sort(), before);
});

test("Live Photo pairs convert the motion once, regardless of selection order", async () => {
  const photo = join(directory, "IMG_1276.jpg");
  const companion = join(directory, "IMG_1276.MOV");
  const id = "a3177da6-a0ac-4b28-a09c-bcf0c8b07fff";
  await generate("-f", "lavfi", "-i", "testsrc2=size=480x320", "-frames:v", "1", photo);
  // A paired motion track and an asset ID in the still's metadata region.
  await writeFile(photo, id, { flag: "a" });
  await generate(
    "-f",
    "lavfi",
    "-i",
    "testsrc2=size=320x240:duration=2",
    "-c:v",
    "libx264",
    "-movflags",
    "use_metadata_tags",
    "-metadata",
    "com.apple.quicktime.content.identifier=" + id,
    companion,
  );
  for (const [paths, format] of [
    [[photo, companion], "mp4"],
    [[companion, photo], "gif"],
    [[photo], "mp4"],
    [[photo], "apng"],
  ] as [string[], string][]) {
    const selection = selectionFor(paths, engine);
    assert.equal(selection.count, 1);
    if (paths.length > 1) {
      assert.deepEqual(
        selection.formats.slice(0, 2).map((f) => f.id),
        ["mp4", "gif"],
      );
    }
    const job = makeJob(selection, {}, format)!;
    const batch = await inspectFiles(tools, paths, signal, () => {}, job.options);
    assert.equal(selectionError(batch, engine, job.options), undefined);
    const results = await convertFiles(tools, planner, batch, job.options, signal, () => {});
    assert.equal(results.length, 1);
    assert.deepEqual(convertedSources(results), new Set(paths));
    assert.deepEqual(remaining(batch, results), { sources: [], rejected: [] });
    const clip = await inspect(tools, results[0].output!.path);
    assert.equal(clip.picture?.width, 320);
    assert.ok(clip.durationMs >= 1800 && clip.durationMs <= 2200);
    if (format === "gif") {
      const history = learn({}, job, convertedSources(results), engine.catalog);
      assert.equal(selectionFor(paths, engine, history).formats[0].id, "gif");
      assert.equal(selectionFor([photo], engine, history).formats[0].id, "webp");
    }
  }
  // With the identifier gone, the same neighboring movie must be ignored.
  await writeFile(photo, (await readFile(photo)).subarray(0, -id.length));
  const ordinary = await inspectFiles(tools, [photo], signal, () => {}, options("mp4"));
  assert.equal(ordinary.sources[0].kind, "image");
  assert.equal(ordinary.sources[0].motionPath, undefined);
});

test("a silent movie cannot start a model download", async () => {
  const batch = await inspectFiles(tools, [silent], signal, () => {});
  const target = options("txt");
  assert.match(selectionError(batch, engine, target)!, /no audio/);
  assert.throws(() => planner(batch.sources[0], target));
});
