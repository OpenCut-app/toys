import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import {
  encodingFor,
  outputExtension,
  parseTarget,
  readHistory,
  settingsFor,
  type History,
  type Source,
} from "../src/formats.ts";
import { defaultsFor, hintFor } from "../src/defaults.ts";
import { forget, rank, remembers } from "../src/preference.ts";
import { createEngine } from "../src/plan.ts";
import { eligibleFiles } from "../src/selection.ts";
import { destinationsFor, selectionFor, learn, makeJob } from "../src/targets.ts";

const engine = createEngine(
  await WebAssembly.compile(await readFile(new URL("../assets/convert.wasm", import.meta.url))),
);
const pick = (name: string, history: History = {}) => selectionFor([name], engine, history).formats[0].id;

test("related source representations do not promise a different writer", () => {
  for (const [suffix, family] of [
    ["j2k", "image"],
    ["svgz", "image"],
    ["heif", "image"],
    ["aifc", "audio"],
    ["ssa", "subtitle"],
  ]) {
    assert.equal(hintFor("input." + suffix, engine.catalog).family, family);
    assert.throws(() => parseTarget(engine.catalog, "." + suffix), /Unknown output format/);
  }
});

test("the first suggestion considers filename clues, aliases, and the original format", () => {
  for (const [name, id] of [
    ["IMG_0319.HEIF", "jpg"],
    ["IMG_0021.jpeg", "webp"],
    ["clip.MOV", "mp4"],
    ["Screen Recording 2026.mp4", "gif"],
    ["official_music_video.mp4", "mp3"],
    ["animation.gif", "mp4"],
    ["icon.gif", "mp4"],
    ["loop.apng", "mp4"],
    ["clip.mp4", "mp3"],
    ["video_no_audio.mp4", "gif"],
    ["muted.mp4", "gif"],
    ["interview.mov", "mp3"],
    ["Screen_Recording 2026.mov", "gif"],
    ["animated-sticker.webp", "mp4"],
    ["portrait.webp", "jpg"],
    ["IMG_0123.WEBP", "jpg"],
    ["logo.webp", "png"],
    ["photo.HEIC", "jpg"],
    ["scan.jpeg", "pdf"],
    ["invoice.pdf", "docx"],
    ["slide.JFIF", "jpg"],
    ["song.M4A", "mp3"],
    ["voice-note.ogg", "mp3"],
    ["capture.wav", "mp3"],
    ["track.mp3", "wav"],
    ["cover.webp", "png"],
    ["icon.png", "ico"],
    ["scan-17.jpg", "pdf"],
    ["voice.wav", "mp3"],
    ["captions.srt", "vtt"],
  ])
    assert.equal(pick(name), id, name);
});

test("a silent clip narrows the shared list after inspection", () => {
  const files: Source[] = [
    { path: "silent.mp4", kind: "video", durationMs: 5000 },
    { path: "audio.mp4", kind: "video", durationMs: 5000, sound: { index: 1, channels: 2, sampleRate: 48000 } },
  ];
  const paths = files.map((f) => f.path);
  assert.ok(selectionFor(paths, engine).formats.some((f) => f.id === "mp3"));
  const selection = selectionFor(paths, engine, {}, files);
  assert.ok(selection.formats.length);
  assert.ok(selection.formats.every((f) => f.kind !== "audio" && f.id !== "txt"));
  assert.equal(makeJob(selection, {}, "mp3"), undefined);
  assert.equal(makeJob(selectionFor(paths, engine, {}, files.slice(1)), {}), undefined);
});

test("a known still cannot request APNG, including in an otherwise moving batch", () => {
  for (const paths of [
    ["still.png"],
    ["still.jpg"],
    ["page.pdf"],
    ["clip.mov", "photo.png"],
    ["still.png", "animation.gif"],
  ]) {
    const menu = selectionFor(paths, engine);
    assert.ok(makeJob(menu, {}, "png"));
    assert.equal(makeJob(menu, {}, "apng"), undefined);
  }
  for (const name of ["clip.mov", "animation.gif", "animated.webp", "loop.apng", "IMG_1234.HEIC"]) {
    assert.ok(makeJob(selectionFor([name], engine), {}, "apng"), name);
    const still: Source = { path: name, kind: "image", durationMs: 0 };
    assert.equal(makeJob(selectionFor([name], engine, {}, [still]), {}, "apng"), undefined);
  }
});

test("failed conversions teach nothing and 150 successful photos give one observation without paths", () => {
  const photos = Array.from({ length: 150 }, (_, i) => `private/trip-${i}.jpeg`);
  const paths = [...photos, "family-video.mov"];
  const job = makeJob(selectionFor(paths, engine), {}, "png")!;
  assert.deepEqual(learn({}, job, new Set(), engine.catalog), {});
  const history = learn({}, job, new Set(photos), engine.catalog);
  assert.equal(history.png?.recent?.length, 1);
  assert.equal(history.png?.recent?.[0].batch, true);
  assert.equal(history.mov, undefined);
  assert.doesNotMatch(JSON.stringify(history), /private|trip-|family-video/);
  const saved = readHistory(JSON.stringify(history), engine.catalog);
  assert.equal(selectionFor(["a.jpg", "b.jpg"], engine, saved).formats[0].id, "png");
});

test("where an input came from is a ranking signal: a pasted image ranks Text first, a selected file as before", () => {
  const shot = "opencut-paste-1/Screenshot.png";
  const other = "opencut-paste-2/Screenshot (2).png";
  const menu = (paths: string[], pasted: string[] = [], history: History = {}) =>
    selectionFor(paths, engine, history, undefined, undefined, new Set(pasted));
  const ids = (...args: Parameters<typeof menu>) => menu(...args).formats.map((f) => f.id);
  assert.equal(ids([shot], [shot])[0], "txt");
  assert.equal(ids([shot, other], [shot, other])[0], "txt");
  // The same file selected from disk, or alongside a pasted image, ranks by its usual signals.
  assert.deepEqual(ids([shot]), ids(["Screenshot.png"]));
  assert.equal(ids([shot])[0], "webp");
  assert.deepEqual(ids(["photo.jpg", shot], [shot]), ids(["photo.jpg", shot]));

  // Choices made for pasted images are learned apart from the same kind of file on disk.
  let history: History = {};
  for (let i = 0; i < 3; i++) {
    const job = makeJob(menu([shot], [shot], history), history, "jpg")!;
    history = learn(history, job, new Set([shot]), engine.catalog);
  }
  assert.equal(ids([shot], [shot], history)[0], "jpg");
  assert.equal(ids(["Screenshot.png"], [], history)[0], "webp");
});

test("an explicit correction overtakes passive defaults and fades with age", () => {
  const paths = ["clip.mp4"];
  let history: History = {};
  const now = Date.now();
  function record(choice: string | undefined, at: number) {
    const job = makeJob(selectionFor(paths, engine, history), history, choice)!;
    history = learn(history, job, new Set(paths), engine.catalog, at);
  }
  for (let i = 0; i < 60; i++) record(undefined, now - 100 + i);
  assert.equal(history.mp3?.recent?.length, 48);
  record("gif", now - 10);
  assert.equal(pick("other.mp4", history), "gif");
  record("mp3", now);
  assert.equal(pick("other.mp4", history), "mp3");
  assert.equal(pick("Screen Recording.mp4", history), "gif");
  assert.equal(pick("other.mov", history), "mp4");
  history = {};
  record("gif", now - 365 * 86400000);
  assert.equal(pick("other.mp4", history), "mp3");
});

test("single and batch preferences can diverge for the same source extension", () => {
  let history: History = {};
  for (const [paths, output] of [
    [["a.mov"], "mp3"],
    [["a.mov", "b.mov"], "webm"],
  ] as [string[], string][]) {
    const job = makeJob(selectionFor(paths, engine, history), history, output)!;
    history = learn(history, job, new Set(paths), engine.catalog);
  }
  assert.equal(pick("one.mov", history), "mp3");
  assert.equal(selectionFor(["one.mov", "two.mov"], engine, history).formats[0].id, "webm");
});

test("each input extension has a useful first choice without prior conversions", () => {
  const expected: Record<string, string[]> = {
    jpg: ["heic", "avif", "tiff", "jp2", "jls", "jxl"],
    docx: ["pdf"],
    md: ["html"],
    html: ["md"],
    glb: ["fbx", "obj", "usdz"],
    obj: ["stl"],
    usdz: ["glb"],
    webp: ["jpg", "png"],
    png: [
      "webp",
      "bmp",
      "ico",
      "tga",
      "qoi",
      "exr",
      "hdr",
      "dpx",
      "ppm",
      "pgm",
      "pbm",
      "pam",
      "pcx",
      "sgi",
      "pfm",
      "xbm",
      "psd",
      "svg",
    ],
    mp4: [
      "gif",
      "apng",
      "mov",
      "webm",
      "mkv",
      "avi",
      "mpeg",
      "ts",
      "m2ts",
      "flv",
      "3gp",
      "3g2",
      "ogv",
      "vob",
      "asf",
      "f4v",
    ],
    mp3: ["mp4", "wav", "m4a", "flac", "aac", "ogg", "opus", "wma", "ac3", "eac3", "mp2", "amr", "au", "mka", "dts"],
    wav: ["mp3", "aiff", "caf", "w64"],
    flac: ["tta", "wv"],
    vtt: ["srt"],
    srt: ["vtt", "ass", "ttml", "lrc"],
  };
  assert.deepEqual(
    [...Object.values(expected).flat(), "docx", "txt", "zip"].sort(),
    engine.catalog.map((f) => f.id).sort(),
  );
  for (const [target, ids] of Object.entries(expected))
    for (const id of ids) {
      const format = engine.catalog.find((f) => f.id === id)!;
      for (const extension of [id, ...format.suffixes.filter((s) => s.equivalent).map((s) => s.name)]) {
        const file = "untitled." + extension.toUpperCase();
        assert.equal(pick(file), target, file);
      }
    }
  for (const [suffix, expected] of Object.entries({
    jfif: "jpg",
    m4v: "mp4",
    wmv: "mp4",
    m4r: "mp3",
    m4b: "mp3",
    oga: "mp3",
  }))
    assert.equal(pick("untitled." + suffix), expected, suffix);
});

test("common alternatives stay ahead of still frames for MP4 and animations", () => {
  const ids = (name: string) => selectionFor([name], engine).formats.map((f) => f.id);
  assert.deepEqual(ids("clip.mp4").slice(0, 2), ["mp3", "gif"]);
  assert.deepEqual(ids("image.webp").slice(0, 2), ["png", "jpg"]);
  for (const name of ["a.gif", "a.apng", "animated.webp"]) {
    const choices = ids(name);
    assert.deepEqual(choices.slice(0, 2), ["mp4", "webm"]);
    assert.ok(choices.indexOf("mov") < choices.indexOf("png"));
    assert.ok(choices.indexOf("mp4") < choices.indexOf("jpg"));
  }
});

test("mixed extensions converge on a practical shared format, regardless of order", () => {
  const cases: [string[], string][] = [
    [["one.mov", "two.mp4"], "mp4"],
    [["one.webm", "two.mkv", "three.mp4"], "mp4"],
    [["one.mp4", "two.mp4"], "mp3"],
    [["one.webp", "two.jpg"], "png"],
    [["one.svg", "two.png"], "png"],
    [["logo.webp", "logo.png"], "png"],
    [["one.webp", "two.png"], "png"],
    [["one.heic", "two.avif"], "jpg"],
    [["one.png", "two.jpg"], "webp"],
    [["one.jpg", "two.heic"], "jpg"],
    [["one.gif", "two.apng"], "mp4"],
    [["one.wav", "two.mp3"], "mp3"],
    [["one.m4a", "two.wav"], "mp3"],
    [["one.vtt", "two.srt"], "srt"],
    [["one.mov", "two.wav"], "mp3"],
    [["one.mp4", "two.mp3"], "mp3"],
    [["one.jpg", "two.mov"], "mp4"],
    [["one.mp4", "two.webp", "three.wav"], "mp4"],
    [["one.pdf", "two.png"], "jpg"],
    [["one.htm", "two.pdf"], "txt"],
    [["one.md", "two.png"], "txt"],
    [["one.gif", "two.mp4"], "mp4"],
    [["one.unknown", "two.webp"], "png"],
  ];
  for (const [files, expected] of cases) {
    for (const selection of [files, [...files].reverse()]) {
      const menu = selectionFor(selection, engine);
      assert.equal(menu.count, files.length);
      assert.equal(menu.formats[0].id, expected, files.join(" "));
      const job = makeJob(menu, {})!;
      assert.equal(job.options.format.id, expected);
      assert.deepEqual(job.paths, selection);
      assert.equal(job.explicit, false);
    }
  }
});

test("no common destination means no job, even for an explicit shortcut", () => {
  for (const paths of [[], ["one.jpg", "two.7z"], ["clip.mp4", "subtitles.srt"], ["image.jpg", "model.obj"]]) {
    const menu = selectionFor(paths, engine);
    assert.deepEqual(menu.formats, []);
    assert.equal(makeJob(menu, {}), undefined);
    assert.equal(makeJob(menu, {}, "png"), undefined);
  }
  const mixed = selectionFor(["movie.mp4", "image.jpg"], engine);
  assert.equal(makeJob(mixed, {}, "mp3"), undefined);
  assert.equal(makeJob(mixed, {}, "gif")?.options.format.id, "gif");
});

test("one choice is learned once per successful input pattern, never once per file", () => {
  const mixed = ["one.mov", "two.jpg", "three.jpg"];
  const job = makeJob(selectionFor(mixed, engine), {}, "gif")!;
  const history = learn({}, job, new Set(mixed), engine.catalog);
  assert.equal(history.gif?.count, 1);
  assert.deepEqual(
    history.gif?.recent?.map((e) => [e.from, e.batch, e.manual]),
    [
      ["mov", true, true],
      ["jpg", true, true],
    ],
  );
  assert.equal(selectionFor(mixed, engine, history).formats[0].id, "gif");
  assert.equal(selectionFor(["other.mov", "other.mp3"], engine, history).formats[0].id, "mp3");
});

test("repeated choices for movies don't override a silent clip, screen recording or a different input type", () => {
  const paths = ["movie.mp4"];
  const job = makeJob(selectionFor(paths, engine, {}), {}, "mp3")!;
  let history: History = {};
  for (let i = 0; i < 48; i++) history = learn(history, job, new Set(paths), engine.catalog);
  assert.equal(pick("silent.mp4", history), "gif");
  assert.equal(pick("Screen Recording.mp4", history), "gif");
  assert.equal(pick("movie.gif", history), "mp4");
  const recording = ["Screen Recording.mp4"];
  const corrected = makeJob(selectionFor(recording, engine, history), history, "webm")!;
  history = learn(history, corrected, new Set(recording), engine.catalog);
  assert.equal(pick("Screen Recording 2.mp4", history), "webm");
  assert.equal(pick("movie.mp4", history), "mp3");
});

const extensions = engine.catalog
  .flatMap((f) => [f.id, ...f.suffixes.map((s) => s.name)])
  .filter((name) => eligibleFiles(["sample." + name]).accepted.length);

test("every pair of input extensions offers the same defaults in either order", () => {
  const names = extensions;
  function choices(paths: string[]) {
    const menu = selectionFor(paths, engine);
    const job = makeJob(menu, {});
    assert.equal(job?.options.format.id, menu.formats[0]?.id);
    return menu.formats.map((format) => format.id);
  }
  for (const [index, name] of names.entries()) {
    for (const other of names.slice(index)) {
      const a = "left." + name,
        b = "right." + other;
      assert.deepEqual(choices([a, b]), choices([b, a]), name + " + " + other);
    }
  }
});

test("each compatible format has an intentional position independent of catalog order", () => {
  for (const id of extensions) {
    const name = "untitled." + id;
    const hint = hintFor(name, engine.catalog);
    const { order } = defaultsFor([hint]);
    const choices = selectionFor([name], engine).formats;
    assert.deepEqual(
      choices.filter((choice) => !order.includes(choice.id)),
      [],
      name,
    );
    assert.deepEqual(rank([...choices].reverse(), [hint], {}, false), choices, name);
    if (choices.some((choice) => choice.id === hint.from)) assert.equal(choices.at(-1)?.id, hint.from, name);
  }
  const ids = (name: string, count: number) =>
    selectionFor([name], engine)
      .formats.slice(0, count)
      .map((choice) => choice.id);
  assert.deepEqual(ids("clip.mp4", 6), ["mp3", "gif", "webm", "mov", "wav", "m4a"]);
  assert.deepEqual(ids("Screen Recording.mp4", 5), ["gif", "webm", "webp", "mov", "mkv"]);
  assert.deepEqual(ids("interview.mp4", 5), ["mp3", "txt", "wav", "m4a", "flac"]);
  assert.deepEqual(ids("track.mp3", 5), ["wav", "m4a", "flac", "ogg", "aac"]);
  assert.deepEqual(ids("drawing.svg", 5), ["png", "pdf", "jpg", "webp", "ico"]);
  assert.deepEqual(ids("page.pdf", 4), ["docx", "jpg", "png", "txt"]);
});

test("successful corrections reshuffle the alternatives below the latest choice", () => {
  const paths = ["clip.mp4"];
  let history: History = {};
  const now = Date.now();
  for (const [i, video] of ["mov", "wav", "webm"].entries()) {
    const job = makeJob(selectionFor(paths, engine, history), history, video)!;
    history = learn(history, job, new Set(paths), engine.catalog, now - 3000 + i * 1000);
  }
  const ids = selectionFor(paths, engine, history).formats.map((f) => f.id);
  assert.deepEqual(ids.slice(0, 5), ["webm", "mov", "wav", "mp3", "gif"]);
  assert.equal(ids.at(-1), "mp4");
  assert.equal(pick("recording.gif", history), "mp4");
});

test("same-format compression never promotes a no-op on a later job", () => {
  const paths = ["clip.mp4"];
  const compressed = makeJob(selectionFor(paths, engine), {}, "mp4")!;
  const history = learn({}, compressed, new Set(paths), engine.catalog);
  const ids = selectionFor(paths, engine, history).formats.map((f) => f.id);
  assert.equal(ids[0], "mp3");
  assert.equal(ids.at(-1), "mp4");
  assert.ok(ids.indexOf("jpg") < ids.indexOf("xbm"));
  const photos = selectionFor(["photo.jpg"], engine).formats.map((f) => f.id);
  assert.ok(photos.indexOf("mp4") < photos.indexOf("xbm"));
});

test("Live Photos stay together in a mixed selection and unrelated files stay separate", () => {
  const files = ["one/IMG_1001.HEIC", "one/IMG_1001.MOV", "other.jpg", "photo.jpg"];
  const menu = selectionFor(files, engine);
  assert.equal(menu.count, 3);
  assert.equal(menu.formats[0].id, "mp4");
  assert.ok(menu.formats.every((format) => (format.kind === "video" || format.motion) && format.id !== "mov"));
  assert.ok(destinationsFor(menu).every((target) => outputExtension(target) !== "mov"));
  assert.equal(selectionFor(["one/IMG_1001.HEIC", "two/IMG_1001.MOV"], engine).count, 2);
  assert.equal(selectionFor(["cover.jpg", "cover.mov"], engine).count, 2);
  assert.equal(selectionFor(["IMG_1.heic", "IMG_1.jpg", "IMG_1.mov"], engine).count, 3);
});

test("one catalog entry supplies every real filename and setting without inventing input extensions", () => {
  const ids = engine.catalog.map((f) => f.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const format of engine.catalog) {
    for (const name of [format.id, ...format.suffixes.map((s) => s.name)]) {
      const target = parseTarget(engine.catalog, "." + name.toUpperCase());
      assert.equal(target.format?.id, format.id);
      assert.equal(target.suffix ?? target.format?.id, name);
    }
    for (const name of format.aliases) {
      assert.equal(parseTarget(engine.catalog, name).format?.id, format.id);
      assert.throws(() => parseTarget(engine.catalog, "." + name));
    }
    for (const encoding of format.encodings) {
      for (const name of encoding.shortcuts) {
        const target = parseTarget(engine.catalog, name);
        assert.equal(target.format?.id, format.id);
        assert.equal(target.encoding, encoding.codec);
        assert.throws(() => parseTarget(engine.catalog, "." + name));
      }
    }
  }
  for (const name of ["s16", "s24", "f32", "float"]) {
    assert.throws(() => parseTarget(engine.catalog, name));
    assert.ok(parseTarget(engine.catalog, "wav " + name).encoding);
  }
  for (const name of [
    "wav24",
    "wav32",
    "prores",
    "alac",
    "transcribe",
    "transcript",
    "ocr",
    "word",
    "vorbis",
    "text",
  ]) {
    assert.equal(hintFor("track." + name, engine.catalog).family, "file");
    assert.throws(() => parseTarget(engine.catalog, "." + name));
  }
  for (const name of ["hevc", "h265", "av1"]) {
    assert.equal(hintFor("track." + name, engine.catalog).family, "video");
    assert.throws(() => parseTarget(engine.catalog, "." + name));
  }
});

test("selectable filename variants share settings and history with their container", () => {
  const paths = ["movie.mkv"];
  const menu = selectionFor(paths, engine);
  const choices = destinationsFor(menu).map(outputExtension);
  assert.equal(new Set(choices).size, choices.length);
  for (const [suffix, id] of Object.entries({
    m4b: "m4a",
    m4r: "m4a",
    oga: "ogg",
    m4v: "mp4",
    wmv: "asf",
    jfif: "jpg",
  })) {
    assert.ok(choices.includes(suffix));
    const job = makeJob(menu, {}, suffix)!;
    assert.equal(job.options.format.id, id);
    assert.equal(outputExtension(job.options), suffix);
    assert.equal(job.options.format, makeJob(menu, {}, id)!.options.format);
    const history = learn({}, job, new Set(paths), engine.catalog);
    assert.deepEqual(Object.keys(history), [id]);
    assert.equal(outputExtension(makeJob(menu, history, id)!.options), id);
  }
});

test("a bare format retains its saved encoding unless a shortcut requires another one", () => {
  const history: History = {
    mp4: { quality: 82, location: "source", encoding: "hevc", count: 1, lastUsed: 1 },
    wav: { quality: 82, location: "source", encoding: "pcm_s24le", count: 1, lastUsed: 1 },
  };
  for (const [name, codec] of [
    ["mp4", "hevc"],
    ["m4v 1080p", "hevc"],
    ["mp4 av1", "av1"],
    ["mp4 5mb", "h264"],
    ["wav", "pcm_s24le"],
    ["wav 16-bit", "pcm_s16le"],
  ]) {
    const { format, ...limits } = parseTarget(engine.catalog, name);
    assert.ok(format);
    const options = { ...settingsFor(format, history), ...limits };
    assert.equal(encodingFor(options).codec, codec, name);
  }
  assert.throws(() => parseTarget(engine.catalog, "mp4 hevc 5mb"), /HEVC/);
});

test("legacy codec and suffix preferences merge once into the most recent container settings", () => {
  const entry = { count: 2, quality: 60, location: "source", lastUsed: 1 };
  const prior = {
    mp4: entry,
    hevc: { ...entry, lastUsed: 3, quality: 95 },
    m4v: { ...entry, lastUsed: 2 },
    wav32: entry,
    prores: entry,
    m4r: entry,
    alac: { ...entry, lastUsed: 2 },
  };
  const history = readHistory(JSON.stringify(prior), engine.catalog);
  assert.deepEqual(Object.keys(history).sort(), ["m4a", "mov", "mp4", "wav"]);
  assert.equal(history.mp4?.count, 6);
  assert.equal(history.mp4?.quality, 95);
  assert.equal(history.m4a?.count, 4);
  for (const [id, codec] of Object.entries({ mp4: "hevc", wav: "pcm_f32le", mov: "prores", m4a: "alac" })) {
    const format = engine.catalog.find((f) => f.id === id)!;
    assert.equal(encodingFor(settingsFor(format, history)).codec, codec);
  }
  assert.deepEqual(readHistory(JSON.stringify(history), engine.catalog), history);
});

// Teach the menu that a pasted screenshot goes to JPEG and a movie to GIF.
function rememberedChoices(remembering = true) {
  const shot = "opencut-paste-1/Screenshot.png";
  let history: History = {};
  for (const [paths, pasted, choice] of [
    [[shot], [shot], "jpg"],
    [["clip.mp4"], [], "gif"],
  ] as [string[], string[], string][]) {
    for (let i = 0; i < 3; i++) {
      const menu = selectionFor(paths, engine, history, undefined, undefined, new Set(pasted));
      const job = makeJob(menu, history, choice)!;
      job.options = { ...job.options, quality: 60 };
      history = learn(history, job, new Set(paths), engine.catalog, Date.now(), remembering);
    }
  }
  return { shot, history };
}
const menuIds = (paths: string[], history: History, pasted: string[] = []) =>
  selectionFor(paths, engine, history, undefined, undefined, new Set(pasted)).formats.map((f) => f.id);

test("with remembering off, past choices don't affect the menu and new ones aren't stored", () => {
  const { shot, history } = rememberedChoices();
  assert.equal(menuIds([shot], history, [shot])[0], "jpg");
  assert.equal(menuIds(["other.mp4"], history)[0], "gif");
  // The menu ranks only by the built-in signals: kind of input, filename clues, pasted or not.
  for (const [paths, pasted] of [
    [[shot], [shot]],
    [["other.mp4"], []],
    [["Screen Recording.mov"], []],
    [["photo.jpg", "b.png"], []],
  ] as [string[], string[]][])
    assert.deepEqual(menuIds(paths, forget(history), pasted), menuIds(paths, {}, pasted));

  // Converting with remembering off records no choice, only the format's settings.
  const off = rememberedChoices(false).history;
  assert.equal(remembers(off), false);
  assert.deepEqual(menuIds([shot], off, [shot]), menuIds([shot], {}, [shot]));
  assert.equal(
    settingsFor(
      engine.catalog.find((f) => f.id === "gif")!,
      off,
    ).quality,
    60,
  );
  const job = makeJob(selectionFor(["next.mp4"], engine, history), history, "webm")!;
  const after = learn(history, job, new Set(["next.mp4"]), engine.catalog, Date.now(), false);
  for (const id of new Set([...Object.keys(history), ...Object.keys(after)])) {
    assert.equal(after[id]?.count ?? 0, history[id]?.count ?? 0, id);
    assert.deepEqual(after[id]?.recent ?? [], history[id]?.recent ?? [], id);
  }
});

test("forgetting clears what was remembered, keeps each format's settings and stays forgotten", () => {
  const { shot, history } = rememberedChoices();
  assert.equal(remembers(history), true);
  assert.equal(remembers({}), false);
  const forgotten = readHistory(JSON.stringify(forget(history)), engine.catalog);
  assert.equal(remembers(forgotten), false);
  assert.deepEqual(menuIds([shot], forgotten, [shot]), menuIds([shot], {}, [shot]));
  assert.deepEqual(menuIds(["other.mp4"], forgotten), menuIds(["other.mp4"], {}));
  assert.equal(
    settingsFor(
      engine.catalog.find((f) => f.id === "jpg")!,
      forgotten,
    ).quality,
    60,
  );
  // Remembering again starts from nothing: one new choice, not the old ones.
  const job = makeJob(selectionFor(["next.mp4"], engine, forgotten), forgotten, "webm")!;
  const again = learn(forgotten, job, new Set(["next.mp4"]), engine.catalog);
  assert.deepEqual(
    Object.entries(again).flatMap(([id, entry]) => (entry?.recent ?? []).map(() => id)),
    ["webm"],
  );
  assert.equal(again.gif?.count, 0);
  assert.equal(menuIds(["other.mp4"], again)[0], "webm");
});
