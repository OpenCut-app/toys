import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { after, test } from "node:test";
import { promisify } from "node:util";
import { crc32 } from "node:zlib";
import { unzipSync } from "fflate";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { PNG } from "pngjs";
import jpeg from "jpeg-js";
import { Box3 } from "three";
import { OBJLoader } from "three/addons/loaders/OBJLoader.js";
import { STLLoader } from "three/addons/loaders/STLLoader.js";
import { ensureSpeechModel } from "../src/downloads.ts";
import { alreadyMatches } from "../src/batch.ts";
import { convert } from "../src/encode.ts";
import { settingsFor, parseTarget } from "../src/formats.ts";
import { imageTask } from "../src/images.ts";
import { createEngine } from "../src/plan.ts";
import { inspect, localTools, needsMediaTools } from "../src/probe.ts";
import { eligibleFiles } from "../src/selection.ts";
import { selectionFor } from "../src/targets.ts";

const directory = await mkdtemp(join(tmpdir(), "OpenCut local conversions-"));
after(async () => rm(directory, { force: true, recursive: true }));
const assets = resolve("assets");
const tools = localTools(assets, join(directory, "cache"));
const engine = createEngine(await WebAssembly.compile(await readFile(join(assets, "convert.wasm"))), tools.encoders);
const signal = new AbortController().signal;
function options(id: string) {
  const { format, suffix } = parseTarget(engine.catalog, id);
  assert.ok(format);
  return { ...settingsFor(format, {}), suffix };
}
async function local(path: string, id: string) {
  const target = options(id);
  assert.equal(needsMediaTools(path, target), false);
  const source = await inspect(tools, path, signal);
  return (await convert(tools, engine.plan, source, target, signal)).path;
}

test("HTM and HTML share one document format and markup never offers page or media encoders", async () => {
  const paths = ["guide.HTM", "index.html", "notes.md"];
  assert.deepEqual(eligibleFiles(paths).accepted, paths);
  assert.equal(options(".htm").format.id, "html");
  assert.equal(options("md").format.kind, "document");
  const path = join(directory, "guide.HTM");
  await writeFile(path, "<h1>Guide</h1>");
  const source = await inspect(tools, path);
  assert.ok(alreadyMatches(source, options("html")));
  for (const files of [undefined, [source]]) {
    const selection = selectionFor([path], engine, {}, files);
    assert.deepEqual(
      selection.formats.map((format) => format.id),
      ["md", "txt", "html"],
    );
  }
  assert.throws(() => engine.plan(source, options("pdf")), /Cannot convert/);
  assert.throws(
    () => engine.plan({ path: "page.pdf", kind: "document", durationMs: 0 }, options("md")),
    /Cannot convert/,
  );
});

test("exact HTML extensions preserve existing bytes and name newly rendered pages", async () => {
  const page = join(directory, "Original.htm");
  const original = Buffer.from("\uFEFF<h1>Guide</h1>\r\n<!-- notes -->\r\n");
  await writeFile(page, original);
  const source = await inspect(tools, page);
  assert.ok(alreadyMatches(source, options("html")));
  assert.ok(!alreadyMatches(source, options(".html")));
  const copy = await local(page, ".html");
  assert.equal(basename(copy), "Original.html");
  assert.deepEqual(await readFile(copy), original);
  assert.deepEqual(await readFile(page), original);

  const notes = join(directory, "Notes.md");
  await writeFile(notes, "# Notes");
  const html = await local(notes, ".htm");
  assert.equal(basename(html), "Notes.htm");
  assert.match(await readFile(html, "utf8"), /<h1>Notes<\/h1>/);
});

test("a saved page keeps editable Markdown structure, image links and article headings without page chrome", async () => {
  const path = join(directory, "Teas.htm");
  await writeFile(
    path,
    `<!doctype html>
    <head><title>Site title</title><base href="https://example.org/recipes/"></head>
    <header>Site banner</header><div>Advertisement</div>
    <main><article>
      <header><h1>Caf&eacute; &amp; tea</h1></header>
      <p>Make <strong>two</strong> cups of <em>tea</em> using <a href="guide">the guide</a>.</p>
      <nav>Menu</nav><aside>Subscribe</aside><div role="navigation">Previous</div>
      <h2>Directions</h2><ol start="2"><li>Boil water</li><li>Steep for <code>3 min</code></li></ol>
      <ul><li>Black</li><li>Green</li></ul>
      <pre><code class="language-ts">if (cups &lt; 2) {
  refill();
}</code></pre>
      <table><tr><th>Kind</th><th>Minutes</th></tr><tr><td>Green</td><td>3</td></tr></table>
      <p><img src="../tea.jpg" alt="Tea leaves"></p>
      <script>runTracking()</script><style>body{color:red}</style><!-- Draft -->
      <p hidden>Hidden</p><p aria-hidden="true">Duplicate</p><div style="display:none">Invisible</div>
    </article></main><footer>Copyright</footer>`,
  );
  const output = await local(path, "md");
  assert.equal(basename(output), "Teas.md");
  const md = await readFile(output, "utf8");
  assert.ok(
    md.startsWith("# Café & tea\n\nMake **two** cups of *tea* using [the guide](https://example.org/recipes/guide)."),
  );
  assert.match(md, /## Directions\n\n2\. Boil water\n3\. Steep for `3 min`\n\n- Black\n- Green/);
  assert.ok(md.includes("```ts\nif (cups < 2) {\n  refill();\n}\n```"));
  assert.match(md, /\| Kind +\| Minutes \|\n\| -+ \| -+ \|\n\| Green \| 3 +\|/);
  assert.match(md, /^\[Tea leaves\]\(https:\/\/example\.org\/tea\.jpg\)$/m);
  assert.doesNotMatch(
    md,
    /Site|Advertisement|Menu|Subscribe|Previous|runTracking|color:red|Draft|Hidden|Duplicate|Invisible|Copyright/,
  );
});

test("Markdown renders as standalone UTF-8 HTML with tables, escaped code and inactive raw HTML", async () => {
  const path = join(directory, "Café & cake.md");
  await writeFile(
    path,
    [
      "# Café & cake",
      "",
      "Visit **[the shop](shop.html)**.",
      "",
      "- Tea",
      "- Cake",
      "",
      "| Item | Price |",
      "| --- | --- |",
      "| Tea | 2 |",
      "",
      "```html",
      "<tag>",
      "```",
      "",
      "<script>track()</script>",
      "",
      "[unsafe](javascript:track())",
    ].join("\n"),
  );
  const output = await local(path, "html");
  assert.equal(basename(output), "Café & cake.html");
  const html = await readFile(output, "utf8");
  assert.match(html, /^<!doctype html>[^]*<meta charset="utf-8">[^]*<title>Café &amp; cake<\/title>/);
  assert.match(html, /<h1>Café &amp; cake<\/h1>/);
  assert.ok(html.includes('<strong><a href="shop.html">the shop</a></strong>'));
  assert.match(html, /<ul>\s*<li>Tea<\/li>\s*<li>Cake<\/li>/);
  assert.match(html, /<table>[^]*<th>Item<\/th>[^]*<td>Tea<\/td>/);
  assert.ok(html.includes('<pre><code class="language-html">&lt;tag&gt;'));
  assert.doesNotMatch(html, /<script|href="javascript:/i);
});

test("HTML fragments and Markdown give the same plain text without loading linked resources", async () => {
  const path = join(directory, "Fragment.html");
  await writeFile(
    path,
    `<nav>Navigation</nav><h2>To do</h2>
    <p>Read <a href="notes.md">these <em>notes</em></a> &amp; check <code>units</code>.</p>
    <p><a href="/large"><img src="thumbnail.jpg" alt="Diagram"></a></p>
    <p><a href="javascript:bad()">Label</a> <img src="data:image/png;base64,abc" alt="Icon"></p>
    <footer>Contact</footer>`,
  );
  const md = await local(path, "md");
  const contents = await readFile(md, "utf8");
  assert.ok(contents.includes("[these *notes*](notes.md)"));
  assert.ok(contents.includes("[Diagram](/large)"));
  assert.doesNotMatch(contents, /javascript:|data:image|thumbnail|Navigation|Contact/);
  for (const input of [path, md]) {
    const text = await readFile(await local(input, "txt"), "utf8");
    assert.equal(text, "To do\n\nRead these notes & check units.\n\nDiagram\n\nLabel Icon\n");
  }
});

test("an empty main landmark leaves the article intact and common navigation controls stay out", async () => {
  const path = join(directory, "Article.html");
  await writeFile(
    path,
    `<header><h1>Field notes</h1></header><main> <script>start()</script> </main>
    <div class="notice cookie-banner">Accept cookies</div><div id="sidebar">Related links</div>
    <article><p class="advice">Look <a href="#section"><svg></svg></a>closely.</p>
    <img height="1" width="1" src="/pixel.gif"><p><img data-src="birds.jpg" alt="Birds"></p></article>`,
  );
  assert.equal(
    await readFile(await local(path, "md"), "utf8"),
    "# Field notes\n\nLook closely.\n\n[Birds](birds.jpg)\n",
  );
});

test("an empty page cannot publish a placeholder Markdown file", async () => {
  const path = join(directory, "blank.html");
  await writeFile(path, "<style>p{margin:0}</style><nav>Menu</nav><script>hidden()</script>");
  await assert.rejects(local(path, "md"), /No readable text/);
  assert.ok(!(await readdir(directory)).some((name) => name === "blank.md" || name.startsWith(".opencut-")));
});

test("the Blood catalog routes local files and keeps speech separate from OCR", () => {
  const hints: Record<string, string> = {
    "note.pdf": "docx",
    "catalog.rar": "zip",
    "report.tar.xz": "zip",
    "scene.gltf": "usdz",
    "mesh.stl": "obj",
    "house.usdc": "glb",
  };
  for (const [name, target] of Object.entries(hints)) {
    assert.equal(selectionFor([name], engine).formats[0].id, target, name);
  }
  const sound = { index: 0, sampleRate: 16000, channels: 1 };
  const audio = { kind: "audio" as const, path: "sample.wav", durationMs: 6000, sound };
  assert.equal(engine.plan(audio, options("txt")).operation, "transcribe");
  assert.equal(engine.plan({ ...audio, kind: "video" }, options("txt")).operation, "transcribe");
  assert.equal(engine.outputs({ ...audio, kind: "video", sound: undefined }).has("txt"), false);
  assert.equal(engine.plan({ kind: "image", path: "shot.png", durationMs: 0 }, options("txt")).operation, "text");
  assert.equal(engine.outputs({ kind: "document", path: "note.pdf", durationMs: 0 }).has("docx"), true);
  assert.equal(engine.outputs(audio).has("docx"), false);
  assert.equal(engine.outputs({ kind: "archive", path: "files.rar", durationMs: 0 }).size, 1);
});

test("text PDFs and image-only pages produce editable DOCX paragraphs in order", async () => {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const page = pdf.addPage([612, 270]);
  page.drawText("Monday at ten in London.", { x: 44, y: 130, size: 31, font });
  const original = join(directory, "Monday.pdf");
  await writeFile(original, await pdf.save());
  const png = join(directory, "page.png");
  await imageTask(assets, { type: "pdf", task: "read", path: original, page: 0, target: png });
  const jpg = join(directory, "page.jpg");
  await writeFile(jpg, jpeg.encode(PNG.sync.read(await readFile(png)), 90).data);
  for (const image of [png, jpg])
    assert.match(await readFile(await local(image, "txt"), "utf8"), /Monday at ten in London/);
  const img = await pdf.embedPng(await readFile(png));
  pdf.insertPage(0, [612, 270]).drawText("OpenCut weekly meeting", { x: 44, y: 130, size: 27, font });
  pdf.removePage(1);
  pdf.addPage([612, 270]).drawImage(img, { width: 612, height: 270 });
  const mixed = join(directory, "minutes.pdf");
  await writeFile(mixed, await pdf.save());
  const data = await readFile(await local(mixed, "docx"));
  const xml = Buffer.from(unzipSync(data)["word/document.xml"]).toString("utf8");
  assert.match(xml, /OpenCut weekly meeting[\s\S]+Monday at ten in London/);
  assert.equal(xml.match(/<w:sectPr>/g)?.length, 2);
  const text = await readFile(await local(mixed, "txt"), "utf8");
  assert.match(text, /OpenCut weekly meeting\s+Monday at ten in London/);
});

test("a cancelled model request stays offline and creates no file", async () => {
  const cancel = new AbortController();
  cancel.abort();
  await assert.rejects(
    ensureSpeechModel(tools.cache, cancel.signal, () => assert.fail("should not download")),
    { name: "AbortError" },
  );
  assert.equal((await readdir(directory)).includes("cache"), false);
});

// Minimal RAR 4 stored member. No external fixtures or additional archiver required.
function rar(name: string, contents: Buffer) {
  function header(type: number, flags: number, body: Buffer) {
    const bytes = Buffer.alloc(7 + body.length);
    bytes[2] = type;
    bytes.writeUInt16LE(flags, 3);
    bytes.writeUInt16LE(bytes.length, 5);
    body.copy(bytes, 7);
    bytes.writeUInt16LE(crc32(bytes.subarray(2)) & 65535, 0);
    return bytes;
  }
  const filename = Buffer.from(name);
  const fields = Buffer.alloc(25);
  fields.writeUInt32LE(contents.length, 0);
  fields.writeUInt32LE(contents.length, 4);
  fields[8] = 2;
  fields.writeUInt32LE(crc32(contents), 9);
  fields.writeUInt32LE(0x58581000, 13);
  fields[17] = 20;
  fields[18] = 0x30;
  fields.writeUInt16LE(filename.length, 19);
  fields.writeUInt32LE(0x20, 21);
  return Buffer.concat([
    Buffer.from("526172211a0700", "hex"),
    header(0x73, 0, Buffer.alloc(6)),
    header(0x74, 0x8000, Buffer.concat([fields, filename])),
    contents,
    header(0x7b, 0x4000, Buffer.alloc(0)),
  ]);
}

const systemArchive = process.platform === "win32" || process.platform === "darwin";
test("RAR, 7z and compressed TAR keep member bytes and paths in ZIP", { skip: !systemArchive }, async () => {
  const root = join(directory, "archives");
  await mkdir(join(root, "nested"), { recursive: true });
  const text = Buffer.from("Meeting notes.\r\n");
  const name = "nested/notes.txt";
  await writeFile(join(root, name), text);
  await writeFile(join(root, "meeting.rar"), rar(name, text));
  const run = promisify(execFile);
  await run("tar", ["-czf", "meeting.tar.gz", name], { cwd: root, windowsHide: true });
  await run("tar", ["-c", "--format", "7zip", "-f", "meeting.7z", name], { cwd: root, windowsHide: true });
  for (const [index, ext] of ["rar", "tar.gz", "7z"].entries()) {
    const path = await local(join(root, "meeting." + ext), "zip");
    assert.equal(basename(path), index ? "meeting (" + (index + 1) + ").zip" : "meeting.zip");
    assert.deepEqual(Buffer.from(unzipSync(await readFile(path))[name]), text);
  }
});

test("an archive with a parent reference cannot be published", { skip: !systemArchive }, async () => {
  const source = join(directory, "unsafe.rar");
  await writeFile(source, rar("../outside.txt", Buffer.from("reject")));
  await assert.rejects(local(source, "zip"));
  assert.ok(
    !(await readdir(directory)).some((n) => n === "unsafe.zip" || n === "outside.txt" || n.startsWith(".opencut-")),
  );
});

const tile = "o Tile\nv 0 0 0\nv 2 0 0\nv 2 3 1\nv 0 3 1\nvt 0 0\nvt 1 0\nvt 1 1\nvt 0 1\nf 1/1 2/2 3/3 4/4\n";
test("all twenty model conversions keep the dimensions of a static mesh", async () => {
  const obj = join(directory, "tile.obj");
  await writeFile(obj, tile);
  const sources = new Map([["obj", obj]]);
  for (const type of ["stl", "glb", "fbx", "usdz"]) sources.set(type, await local(obj, type));
  for (const [from, path] of sources) {
    for (const to of sources.keys()) {
      if (from === to) continue;
      const output = from === "obj" ? sources.get(to)! : await local(path, to);
      const bytes = await readFile(output);
      assert.ok(bytes.length > 100, from + " to " + to);
      let box: Box3;
      if (to === "obj") box = new Box3().setFromObject(new OBJLoader().parse(bytes.toString("utf8")));
      else if (to === "stl") {
        const geo = new STLLoader().parse(new Uint8Array(bytes).buffer);
        geo.computeBoundingBox();
        box = geo.boundingBox!;
      } else {
        const reopened = await local(output, "obj");
        box = new Box3().setFromObject(new OBJLoader().parse(await readFile(reopened, "utf8")));
      }
      assert.deepEqual(
        box.min.toArray().map((n) => Math.abs(n)),
        [0, 0, 0],
        from + " to " + to,
      );
      assert.deepEqual(box.max.toArray(), [2, 3, 1], from + " to " + to);
    }
  }
});

test("a local OBJ with a material keeps its artwork through GLB and USDZ", async () => {
  const obj = join(directory, "material.obj");
  await writeFile(obj, "mtllib tile.mtl\n" + tile.replace("\nf ", "\nusemtl Blue\nf "));
  await writeFile(join(directory, "tile.mtl"), "newmtl Blue\nKd 1 1 1\nmap_Kd tile.png\n");
  const png = new PNG({ width: 2, height: 2 });
  png.data = Buffer.from([255, 0, 0, 255, 0, 0, 255, 255, 10, 90, 35, 255, 0, 0, 0, 255]);
  await writeFile(join(directory, "tile.png"), PNG.sync.write(png));
  const glb = await local(obj, "glb");
  const usdz = await local(glb, "usdz");
  const images = Object.entries(unzipSync(await readFile(usdz))).filter(([key]) => key.endsWith(".png"));
  assert.equal(images.length, 1);
  const tex = PNG.sync.read(Buffer.from(images[0][1]));
  assert.deepEqual(tex.data, Buffer.concat([png.data.subarray(8), png.data.subarray(0, 8)]));
  const data = await readFile(await local(usdz, "glb"));
  const json = JSON.parse(data.toString("utf8", 20, 20 + data.readUInt32LE(12)));
  assert.equal(json.images.length, 1);
  assert.equal(json.materials[0].pbrMetallicRoughness.baseColorTexture.index, 0);
});

test("missing geometry and external 3D assets cannot silently produce empty models", async () => {
  const invalid = join(directory, "empty.obj");
  await writeFile(invalid, "# a comment only\n");
  await assert.rejects(local(invalid, "glb"), /surfaces/);
  const unsafe = join(directory, "unsafe.obj");
  await writeFile(unsafe, "mtllib ../outside.mtl\n" + tile);
  await assert.rejects(local(unsafe, "glb"), /outside/);
  const content = await readdir(directory);
  assert.ok(!content.some((n) => n === "empty.glb" || n === "unsafe.glb" || n.startsWith(".opencut-")));
});
