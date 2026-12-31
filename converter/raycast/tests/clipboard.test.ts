import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { after, test } from "node:test";
import { pathToFileURL } from "node:url";
import { PDFDocument } from "pdf-lib";
import { alreadyMatches, convertedSources, convertFiles, inspectFiles, remaining } from "../src/batch.ts";
import { readPaste } from "../src/clipboard.ts";
import { saveText } from "../src/encode.ts";
import { imageTask } from "../src/images.ts";
import { createEngine } from "../src/plan.ts";
import { localTools } from "../src/probe.ts";
import { makeJob, selectionFor } from "../src/targets.ts";

const root = await mkdtemp(join(tmpdir(), "OpenCut clipboard-"));
after(() => rm(root, { force: true, recursive: true }));
const first = join(root, "first photo é.jpg");
const second = join(root, "movie.mp4");
for (const path of [first, second]) await writeFile(path, "fixture");
const signal = new AbortController().signal;
const noRead = async () => assert.fail("Already read a file or image");
const assets = resolve("assets");
const tools = localTools(assets, join(root, "cache"));
const engine = createEngine(await WebAssembly.compile(await readFile(join(assets, "convert.wasm"))), tools.offer);

test("only pasted file entries supply input paths, and plain text stays available for upload rules", async () => {
  const group = await readPaste(noRead, signal, [], async () => [second, first, second]);
  assert.deepEqual(group.paths, [second, first]);
  const file = await readPaste(
    async () => ({ file: pathToFileURL(first).href }),
    signal,
    [],
    async () => {
      throw new Error("Native clipboard unavailable");
    },
  );
  assert.deepEqual(file.paths, [first]);
  const pasted = (text: string) =>
    readPaste(
      async () => ({ text }),
      signal,
      [],
      async () => [],
    );
  assert.deepEqual((await pasted(first)).paths, []);
  assert.equal((await pasted("PNG or JPG under 2 MB")).text, "PNG or JPG under 2 MB");
  await assert.rejects(
    readPaste(noRead, signal, [], async () => [first, "relative.png"]),
    /local file/,
  );
  assert.deepEqual(await readFile(first, "utf8"), "fixture");
});

test("a cancelled paste removes the incomplete screenshot", async () => {
  const controller = new AbortController();
  let scratch = "";
  await assert.rejects(
    readPaste(noRead, controller.signal, [], async (path) => {
      scratch = dirname(path);
      await writeFile(path, "partial");
      controller.abort();
      return [];
    }),
    { name: "AbortError" },
  );
  await assert.rejects(stat(scratch), { code: "ENOENT" });
});

test("successive screenshots have distinct names in the picker and independent lifetimes", async (t) => {
  const paste = (paths: string[]) =>
    readPaste(noRead, signal, paths, async (path) => {
      await writeFile(path, "fixture");
      return [];
    });
  const a = await paste([]);
  t.after(a.dispose!);
  const b = await paste([...a.paths, join(root, "screenshot (2).PNG")]);
  t.after(b.dispose!);
  assert.equal(basename(a.paths[0]), "Screenshot.png");
  assert.equal(basename(b.paths[0]), "Screenshot (3).png");
  await a.dispose!();
  assert.equal(await readFile(b.paths[0], "utf8"), "fixture");
});

test("a bitmap can be exported as PNG or converted to editable text with a durable save folder", async (t) => {
  const pdf = await PDFDocument.create();
  pdf.addPage([600, 240]).drawText("Friday at three in Paris.", { x: 45, y: 120, size: 32 });
  const input = join(root, "render.pdf");
  await writeFile(input, await pdf.save());
  const pasted = await readPaste(noRead, signal, [], async (target) => {
    await imageTask(assets, { type: "pdf", task: "read", path: input, target, page: 0 });
    return [];
  });
  assert.ok(pasted.dispose);
  t.after(pasted.dispose);
  const [image] = pasted.paths;
  const selection = selectionFor(pasted.paths, engine);
  const { options } = makeJob(selection, {}, "txt")!;
  assert.equal(options.location, "source");
  const batch = await inspectFiles(tools, pasted.paths, signal, () => {}, options);
  const png = makeJob(selection, {}, "png")!.options;
  assert.equal(alreadyMatches(batch.sources[0], png), true);
  batch.sources[0].temporary = true;
  assert.equal(alreadyMatches(batch.sources[0], png), false);
  const results = await convertFiles(tools, engine.plan, batch, options, signal, () => {});
  const [result] = results;
  assert.ok("text" in result);
  assert.match(result.text, /Friday at three in Paris/);
  assert.ok(!result.text.endsWith("\n"));
  assert.equal(result.directory, join(homedir(), "Downloads"));
  assert.deepEqual(await readdir(dirname(image)), [basename(image)]);
  assert.deepEqual([...convertedSources(results)], [image]);
  assert.deepEqual(remaining(batch, results).sources, []);

  const directory = join(root, "saved");
  await mkdir(directory);
  const original = join(directory, "Screenshot.txt");
  await writeFile(original, "untouched");
  const saved = await saveText({ ...result, text: "Edited text", directory });
  assert.equal(basename(saved), "Screenshot (2).txt");
  assert.equal(await readFile(original, "utf8"), "untouched");
  assert.equal(await readFile(saved, "utf8"), "Edited text\n");
  await pasted.dispose();
  await assert.rejects(stat(image), { code: "ENOENT" });
});

test("text results stay in input order even if the save folder does not exist", async () => {
  const files = [join(root, "notes.md"), join(root, "page.html")];
  await writeFile(files[0], "# Notes\n\nHello there");
  await writeFile(files[1], "<p>Example &amp; text</p>");
  const { options } = makeJob(selectionFor(files, engine), {}, "txt")!;
  options.location = "custom";
  options.folder = join(root, "missing");
  const batch = await inspectFiles(tools, files, signal, () => {}, options);
  const results = await convertFiles(tools, engine.plan, batch, options, signal, () => {});
  assert.deepEqual(
    results.map((result) => "text" in result && result.text),
    ["Notes\n\nHello there", "Example & text"],
  );
  assert.deepEqual([...convertedSources(results)], files);
  await assert.rejects(stat(options.folder), { code: "ENOENT" });
});
