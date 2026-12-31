import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { ensureSpeechModel, speechModel } from "../src/downloads.ts";
import { createEngine } from "../src/plan.ts";
import { convert, extractText } from "../src/encode.ts";
import { settingsFor } from "../src/formats.ts";
import { findTools, inspect } from "../src/probe.ts";

test("only a verified model reaches the cache, even after an interrupted or truncated download", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "OpenCut download-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const signal = new AbortController().signal;
  const prior = join(root, speechModel.name);
  await writeFile(prior, "incomplete");
  const remote = t.mock.method(globalThis, "fetch", async (url: string) => {
    assert.equal(url, speechModel.url);
    return new Response(new Uint8Array(1024));
  });
  await assert.rejects(
    ensureSpeechModel(root, signal, () => {}),
    /integrity/,
  );
  const controller = new AbortController();
  await assert.rejects(
    ensureSpeechModel(root, controller.signal, (progress) => {
      if (progress.endsWith("%")) controller.abort();
    }),
    { name: "AbortError" },
  );
  assert.equal(remote.mock.callCount(), 2);
  assert.deepEqual(await readdir(root), [speechModel.name]);
  assert.equal(await readFile(prior, "utf8"), "incomplete");
});

// Opt-in release check. Supply a local recording containing English speech.
// Tests never retrieve weights or upload a sample, even if the cache is wrong.
const cache = process.env.OPENCUT_SPEECH_CACHE;
const recording = process.env.OPENCUT_TEST_RECORDING;
if (cache && recording)
  test("the bundled English model transcribes a real file offline and cancels cleanly", async (t) => {
    t.mock.method(globalThis, "fetch", () => assert.fail("the test must stay offline"));
    assert.equal((await stat(join(cache, speechModel.name))).size, speechModel.size);
    const root = await mkdtemp(join(tmpdir(), "OpenCut transcript-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    const assets = resolve("assets");
    const tools = await findTools(process.env.OPENCUT_MEDIA_TOOLS, assets, cache);
    const engine = createEngine(await WebAssembly.compile(await readFile(join(assets, "convert.wasm"))), tools.offer);
    const format = engine.catalog.find((f) => f.id === "txt")!;
    const source = await inspect(tools, resolve(recording));
    const options = { ...settingsFor(format, {}), location: "custom" as const, folder: join(root, "result") };
    await mkdir(options.folder);
    const stop = new AbortController();
    await assert.rejects(
      convert(tools, engine.plan, source, options, stop.signal, undefined, (label) => {
        if (label.includes("%")) stop.abort();
      }),
      { name: "AbortError" },
    );
    assert.deepEqual(await readdir(options.folder), []);
    const preview = await extractText(tools, engine.plan, source, options, new AbortController().signal);
    assert.deepEqual(await readdir(options.folder), []);
    assert.match(preview.text, /[A-Za-z]+/);
    const output = await convert(tools, engine.plan, source, options, new AbortController().signal);
    const text = await readFile(output.path, "utf8");
    assert.equal(preview.text, text.trimEnd());
    assert.match(text, /[A-Za-z]+/);
    assert.match(output.path, /\.txt$/i);
    if (process.env.OPENCUT_EXPECTED_TEXT)
      assert.ok(text.toLowerCase().includes(process.env.OPENCUT_EXPECTED_TEXT.toLowerCase()));
  });
