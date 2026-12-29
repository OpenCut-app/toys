// The page's own converters against the real libraries: in Node where the
// library runs there too (markup, PDFium, Tesseract, pdf-lib, vtracer,
// three.js), and in headless Chrome for what needs a browser (workers, SVG
// drawing, texture decoding, feature detection), from a Vite build of
// createOperations alone.
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire, register } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { PDFiumLibrary } from "@hyzyla/pdfium";
import { strFromU8, unzipSync } from "fflate";
import { PDFDocument, StandardFonts } from "pdf-lib";
import type { Browser, Page } from "playwright-core";
import { BoxGeometry, Mesh, MeshStandardMaterial, type BufferGeometry, type Object3D } from "three";
import { FBXLoader } from "three/addons/loaders/FBXLoader.js";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { OBJLoader } from "three/addons/loaders/OBJLoader.js";
import { STLLoader } from "three/addons/loaders/STLLoader.js";
import { USDLoader } from "three/addons/loaders/USDLoader.js";
import { STLExporter } from "three/addons/exporters/STLExporter.js";
import { build, type Plugin } from "vite";
import { pageSizes, readPdf, renderPage } from "../src/operations/document.ts";
import { assemble } from "../src/operations/assemble.ts";
import { startOcr } from "../src/operations/ocr.ts";
import { encodePng, type Bitmap } from "../src/operations/png.ts";
import { traceSvg, type Vectorize } from "../src/operations/trace.ts";
import type { createOperations as Create } from "../src/operations/index.ts";
import { launch, serve } from "./browser.ts";

const web = new URL("../", import.meta.url);
const modules = new URL("node_modules/", web);
const require = createRequire(import.meta.url);

// Markup and the FBX writer are the Raycast extension's own files. Their
// packages resolve to this one's, as the page's build dedupes them, so the
// tests need no install in ../raycast.
register(
  "data:text/javascript," +
    encodeURIComponent(`
      const web = ${JSON.stringify(web.href)};
      export async function resolve(specifier, context, next) {
        const bare = !/^(?:[a-z]+:|\\.|\\/)/i.test(specifier);
        if (bare && context.parentURL?.startsWith("file:") && !context.parentURL.startsWith(web))
          return next(specifier, { ...context, parentURL: web + "package.json" });
        return next(specifier, context);
      }`),
);

// GLTFExporter reads its own Blobs with a FileReader, which Node lacks.
globalThis.FileReader ??= class {
  result: ArrayBuffer | null = null;
  onloadend: (() => void) | null = null;
  readAsArrayBuffer(blob: Blob) {
    void blob.arrayBuffer().then((buffer) => {
      this.result = buffer;
      this.onloadend?.();
    });
  }
} as unknown as typeof FileReader;

const dedupe = [
  "hast-util-from-html",
  "hast-util-to-mdast",
  "hast-util-to-text",
  "mdast-util-gfm",
  "mdast-util-to-markdown",
  "micromark",
  "micromark-extension-gfm",
  "three",
];

const words = "Hello from OpenCut";

/** A Letter-size PDF with a line of text on each page. */
async function textPdf(pages = 1) {
  const document = await PDFDocument.create();
  const font = await document.embedFont(StandardFonts.Helvetica);
  for (let i = 0; i < pages; i++) document.addPage([612, 792]).drawText(words, { x: 72, y: 600, size: 40, font });
  return (await document.save()) as Uint8Array<ArrayBuffer>;
}

const pdfium = () => PDFiumLibrary.init();
const ocrFiles = async () =>
  [
    await readFile(new URL("tesseract.js-core/tesseract-core-simd-lstm.wasm", modules)),
    await readFile(new URL("@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz", modules)),
  ] as const;

async function renderedPage(pdf: Uint8Array): Promise<Bitmap> {
  const library = await pdfium();
  try {
    const document = await library.loadDocument(pdf);
    const page = document.getPage(0);
    const bitmap = await page.render({ scale: 2, render: "bitmap" });
    document.destroy();
    return bitmap;
  } finally {
    library.destroy();
  }
}

const pageCount = async (bytes: Uint8Array) => (await PDFDocument.load(bytes)).getPageCount();

describe("in Node", () => {
  test("only markup is reported without workers or a page, and it converts", async () => {
    const { createOperations } = await import("../src/operations/index.ts");
    const operations = await createOperations();
    assert.deepEqual(operations.names, ["markup"]);
    const signal = new AbortController().signal;
    const notes = new Blob(["\uFEFF# Notes\n\nSome *text* & a [link](https://example.org).\n"]);
    const html = await operations.text(notes, "md", "html", "Café & <cake>", { signal });
    assert.equal(html.type, "text/html");
    const page = await html.text();
    assert.match(page, /<title>Café &amp; &lt;cake&gt;<\/title>/);
    assert.match(page, /<h1>Notes<\/h1>/);
    assert.equal(
      (await (await operations.text(notes, "md", "txt", "Notes", { signal })).text()).trim(),
      "Notes\n\nSome text & a link.",
    );
    const site = new Blob([
      "<nav>Menu</nav><main><h2>Tea</h2><p>Green <a href='/green'>tea</a></p></main><footer>©</footer>",
    ]);
    assert.equal(
      await (await operations.text(site, "html", "md", "Tea", { signal })).text(),
      "## Tea\n\nGreen [tea](/green)\n",
    );
    assert.equal(
      await operations.text(notes, "md", "md", "Notes", { signal }).then((blob) => blob.text()),
      await notes.text(),
    );
    await assert.rejects(operations.text(notes, "pdf", "txt", "Notes", { signal }), /cannot run/);
  });

  test("PDFium lists, renders and reads a PDF's pages, to text and to Word", async () => {
    const pdf = await textPdf(2);
    const library = await pdfium();
    try {
      assert.deepEqual(await pageSizes(library, pdf), [
        { width: 1224, height: 1584 },
        { width: 1224, height: 1584 },
      ]);
      const { png, width, height } = await renderPage(library, pdf, 1);
      assert.deepEqual([width, height], [1224, 1584]);
      assert.deepEqual([...png.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
      await assert.rejects(renderPage(library, pdf, 2), /no such page/);

      const fractions: number[] = [];
      const noOcr = async () => assert.fail("a page with text needs no recognition");
      const text = new TextDecoder().decode(await readPdf(library, pdf, "txt", noOcr, (f) => fractions.push(f)));
      assert.equal(text, `${words}\n\n${words}\n`);
      assert.deepEqual(fractions, [0.5, 1]);
      const docx = unzipSync(await readPdf(library, pdf, "docx", noOcr));
      const body = strFromU8(docx["word/document.xml"]);
      assert.equal(body.split(words).length - 1, 2);
    } finally {
      library.destroy();
    }
  });

  test("Tesseract reads a rendered page, and a scanned PDF's text comes back", { timeout: 120_000 }, async () => {
    const page = await renderedPage(await textPdf());
    const ocr = await startOcr(...(await ocrFiles()));
    try {
      assert.match(ocr.read(page), /Hello from OpenCut/);
      // The same page as a picture only: no text layer, so it is recognized.
      const scan = await PDFDocument.create();
      const picture = await scan.embedPng(encodePng(page));
      scan.addPage([612, 792]).drawImage(picture, { x: 0, y: 0, width: 612, height: 792 });
      const library = await pdfium();
      try {
        const bytes = await scan.save();
        let recognized = 0;
        const recognize = async (bitmap: Bitmap) => (recognized++, ocr.read(bitmap));
        const text = new TextDecoder().decode(await readPdf(library, bytes, "txt", recognize));
        assert.equal(recognized, 1);
        assert.match(text, /Hello from OpenCut/);
      } finally {
        library.destroy();
      }
    } finally {
      ocr.close();
    }
  });

  test("pdf-lib combines whole PDFs in order", async () => {
    const parts = [await textPdf(2), await textPdf(3)].map((data) => ({
      type: "pdf" as const,
      data: new Blob([data]),
    }));
    const combined = await assemble(parts);
    assert.equal(combined.type, "application/pdf");
    assert.equal(await pageCount(new Uint8Array(await combined.arrayBuffer())), 5);
    await assert.rejects(assemble([]), /no pages/);
  });

  test("vtracer traces a PNG into an SVG drawn at the requested size", () => {
    const { convertBuffer } = require("@visioncortex/vtracer") as { convertBuffer: Vectorize };
    const svg = traceSvg(convertBuffer, encodePng(twoColors(64, 32)), { width: 128, height: 64 });
    assert.match(svg, /^(<\?xml[^>]*>\s*)?(<!--[^]*?-->\s*)?<svg[^>]* width="128" height="64" viewBox="0 0 64 32"/);
    assert.match(svg, /<path[^>]*fill="#ff0000"/i);
    assert.match(svg, /<\/svg>\s*$/);
  });

  test("three.js converts a model to every format and back with the same triangles", async () => {
    const { convertModel } = await import("../src/operations/mesh.ts");
    const signal = new AbortController().signal;
    const box = new Mesh(new BoxGeometry(1, 2, 3), new MeshStandardMaterial());
    const stl = new File([new STLExporter().parse(box, { binary: true })], "box.STL");
    for (const format of ["glb", "obj", "stl", "fbx", "usdz"] as const) {
      const output = await convertModel([stl], format, signal);
      const scene = await loadModel(format, await output.arrayBuffer());
      assert.deepEqual(triangles(scene), [12], format);
    }
    await assert.rejects(convertModel([new File(["solid"], "box.ply")], "glb", signal), /Choose an OBJ/);
  });

  test("a model's material comes with it, and missing or remote files are refused", async () => {
    const { convertModel } = await import("../src/operations/mesh.ts");
    const signal = new AbortController().signal;
    const obj = "mtllib parts/Paint.mtl\nv 0 0 0\nv 1 0 0\nv 0 1 0\nusemtl red\nf 1 2 3\n";
    const red = new File(["newmtl red\nKd 1 0 0\n"], "paint.mtl");
    const glb = await convertModel([new File([obj], "shape.obj"), red], "glb", signal);
    const json = glbJson(new Uint8Array(await glb.arrayBuffer()));
    assert.deepEqual(json.materials[0].pbrMetallicRoughness.baseColorFactor, [1, 0, 0, 1]);
    // Without its materials, the model keeps its shape.
    assert.ok((await convertModel([new File([obj], "shape.obj")], "stl", signal)).size > 84);

    const textured = new File(["newmtl red\nmap_Kd wood.png\n"], "paint.mtl");
    await assert.rejects(convertModel([new File([obj], "shape.obj"), textured], "glb", signal), /missing/);
    const remote = JSON.stringify({
      asset: { version: "2.0" },
      scene: 0,
      scenes: [{ nodes: [0] }],
      nodes: [{ mesh: 0 }],
      meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
      accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: "VEC3", min: [0, 0, 0], max: [1, 1, 0] }],
      bufferViews: [{ buffer: 0, byteLength: 36 }],
      buffers: [{ uri: "https://example.org/shape.bin", byteLength: 36 }],
    });
    await assert.rejects(convertModel([new File([remote], "shape.gltf")], "glb", signal), /unsupported resource/);
  });
});

function twoColors(width: number, height: number): Bitmap {
  const data = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i++) data.set(i % width < width / 2 ? [255, 0, 0, 255] : [0, 0, 255, 255], i * 4);
  return { data, width, height };
}

function triangles(scene: Object3D) {
  const counts: number[] = [];
  scene.traverse((node) => {
    const geometry = (node as Mesh).geometry as BufferGeometry | undefined;
    if ((node as Mesh).isMesh && geometry)
      counts.push((geometry.index?.count ?? geometry.getAttribute("position").count) / 3);
  });
  return counts;
}

async function loadModel(format: string, data: ArrayBuffer): Promise<Object3D> {
  if (format === "glb") return (await new GLTFLoader().parseAsync(data, "")).scene;
  if (format === "obj") return new OBJLoader().parse(new TextDecoder().decode(data));
  if (format === "stl") return new Mesh(new STLLoader().parse(data));
  if (format === "fbx") return new FBXLoader().parse(data, "");
  return new Promise((done, fail) => new USDLoader().parse(data, "", done, fail));
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function glbJson(glb: Uint8Array): any {
  const view = new DataView(glb.buffer, glb.byteOffset);
  assert.equal(view.getUint32(0, true), 0x46546c67, "a GLB file");
  return JSON.parse(new TextDecoder().decode(glb.subarray(20, 20 + view.getUint32(12, true))));
}

// In the browser: the page below only puts createOperations on globalThis.
type Operations = Awaited<ReturnType<typeof Create>>;
type Scope = typeof globalThis & { createOperations: typeof Create; operations: Operations };

describe("in a browser", () => {
  let browser: Browser | undefined;
  let page: Page;
  let skip = "";
  let stop = async () => {};

  before(async () => {
    const out = await mkdtemp(join(tmpdir(), "opencut-operations-"));
    const index = fileURLToPath(new URL("src/operations/index.ts", web)).replaceAll("\\", "/");
    const entry: Plugin = {
      name: "operations-entry",
      resolveId: (id) => (id === "operations-entry" ? "\0operations-entry" : undefined),
      load: (id) =>
        id === "\0operations-entry"
          ? `import { createOperations } from ${JSON.stringify(index)}; globalThis.createOperations = createOperations;`
          : undefined,
    };
    await build({
      configFile: false,
      root: fileURLToPath(web),
      base: "./",
      publicDir: false,
      logLevel: "silent",
      plugins: [entry],
      // As the page's own build: the Raycast extension's files use this package's libraries.
      resolve: { dedupe: dedupe },
      build: {
        outDir: out,
        emptyOutDir: true,
        target: "es2022",
        rolldownOptions: { input: "operations-entry", output: { entryFileNames: "entry.js" } },
      },
    });
    await writeFile(
      join(out, "index.html"),
      '<!doctype html><meta charset="utf-8"><script type="module" src="./entry.js"></script>',
    );
    const launched = await launch();
    if (!("browser" in launched)) {
      skip = `no browser could be launched (set OPENCUT_BROWSER, or run npx playwright-core install chromium): ${launched.reasons.join("; ")}`;
      await rm(out, { recursive: true, force: true });
      return;
    }
    browser = launched.browser;
    const served = await serve(out);
    stop = async () => {
      served.server.close();
      await rm(out, { recursive: true, force: true });
    };
    page = await browser.newPage();
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(served.url);
    await page.waitForFunction(() => "createOperations" in globalThis);
    await page.evaluate(async () => {
      const scope = globalThis as Scope;
      scope.operations = await scope.createOperations();
    });
    assert.deepEqual(errors, []);
    console.log(`# browser: ${launched.name}`);
  });

  after(async () => {
    await browser?.close();
    await stop();
  });

  test("Chrome runs every one of them", async (t) => {
    if (skip) return t.skip(skip);
    const names = await page.evaluate(() => (globalThis as Scope).operations.names);
    assert.deepEqual([...names].sort(), ["document", "markup", "mesh", "ocr", "pdf", "trace"]);
  });

  test("an SVG is drawn at its own size", async (t) => {
    if (skip) return t.skip(skip);
    const result = await page.evaluate(async () => {
      const { operations } = globalThis as Scope;
      const signal = new AbortController().signal;
      const sized = `<svg xmlns="http://www.w3.org/2000/svg" width="40" height="30pt"><rect width="100%" height="100%" fill="#f00"/></svg>`;
      const boxed = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 16"><rect width="32" height="16" fill="#00f"/></svg>`;
      const out = [];
      for (const svg of [sized, boxed]) {
        const { png, width, height } = await operations.render(new Blob([svg]), "svg", 0, signal);
        const bitmap = await createImageBitmap(png);
        const context = new OffscreenCanvas(width, height).getContext("2d")!;
        context.drawImage(bitmap, 0, 0);
        out.push({
          type: png.type,
          width,
          height,
          bitmap: [bitmap.width, bitmap.height],
          pixel: [...context.getImageData(1, 1, 1, 1).data],
        });
      }
      const broken = await operations.render(new Blob(["<svg"]), "svg", 0, signal).then(
        () => "",
        (error: Error) => error.message,
      );
      return { out, broken };
    });
    assert.deepEqual(result.out, [
      { type: "image/png", width: 40, height: 40, bitmap: [40, 40], pixel: [255, 0, 0, 255] },
      { type: "image/png", width: 64, height: 16, bitmap: [64, 16], pixel: [0, 0, 255, 255] },
    ]);
    assert.match(result.broken, /could not be read/);
  });

  test("a picture's text is recognized in a worker", { timeout: 120_000 }, async (t) => {
    if (skip) return t.skip(skip);
    const text = await page.evaluate(async (words) => {
      const canvas = new OffscreenCanvas(900, 200);
      const context = canvas.getContext("2d")!;
      context.fillStyle = "#fff";
      context.fillRect(0, 0, 900, 200);
      context.fillStyle = "#000";
      context.font = "64px sans-serif";
      context.fillText(words, 40, 120);
      const png = await canvas.convertToBlob({ type: "image/png" });
      const { operations } = globalThis as Scope;
      const result = await operations.text(png, "image", "txt", "words", { signal: new AbortController().signal });
      return { type: result.type, text: await result.text() };
    }, words);
    assert.equal(text.type, "text/plain");
    assert.match(text.text, /Hello from OpenCut/);
  });

  test(
    "a PDF's pages are listed, rendered and read in a worker, and cancelling stops it",
    { timeout: 120_000 },
    async (t) => {
      if (skip) return t.skip(skip);
      const pdf = [...(await textPdf(2))];
      const result = await page.evaluate(async (bytes) => {
        const { operations } = globalThis as Scope;
        const pdf = new Blob([new Uint8Array(bytes)]);
        const signal = new AbortController().signal;
        const pages = await operations.pages(pdf, signal);
        const { png, width, height } = await operations.render(pdf, "pdf", 1, signal);
        const fractions: number[] = [];
        const text = await operations.text(pdf, "pdf", "txt", "doc", { signal, progress: (f) => fractions.push(f) });
        const docx = await operations.text(pdf, "pdf", "docx", "doc", { signal });
        const controller = new AbortController();
        const reading = operations.text(pdf, "pdf", "txt", "doc", { signal: controller.signal });
        controller.abort();
        const aborted = await reading.then(
          () => "finished",
          (error: Error) => error.name,
        );
        return {
          pages,
          rendered: [png.type, width, height],
          fractions,
          text: await text.text(),
          docx: { type: docx.type, size: docx.size },
          aborted,
        };
      }, pdf);
      assert.deepEqual(result.pages, [
        { width: 1224, height: 1584 },
        { width: 1224, height: 1584 },
      ]);
      assert.deepEqual(result.rendered, ["image/png", 1224, 1584]);
      assert.deepEqual(result.fractions, [0.5, 1]);
      assert.equal(result.text, `${words}\n\n${words}\n`);
      assert.equal(result.docx.type, "application/vnd.openxmlformats-officedocument.wordprocessingml.document");
      assert.ok(result.docx.size > 1000);
      assert.equal(result.aborted, "AbortError");
    },
  );

  test("a PDF is assembled from a PDF and a photo, and a PNG traced to an SVG", async (t) => {
    if (skip) return t.skip(skip);
    const pdf = [...(await textPdf(2))];
    const result = await page.evaluate(async (bytes) => {
      const { operations } = globalThis as Scope;
      const signal = new AbortController().signal;
      const canvas = new OffscreenCanvas(64, 32);
      const context = canvas.getContext("2d")!;
      context.fillStyle = "#f00";
      context.fillRect(0, 0, 32, 32);
      context.fillStyle = "#00f";
      context.fillRect(32, 0, 32, 32);
      const jpeg = await canvas.convertToBlob({ type: "image/jpeg" });
      const combined = await operations.assemble(
        [
          { type: "pdf", data: new Blob([new Uint8Array(bytes)]) },
          { type: "jpeg", data: jpeg },
        ],
        signal,
      );
      const svg = await operations.trace(
        await canvas.convertToBlob({ type: "image/png" }),
        { width: 128, height: 64 },
        signal,
      );
      const root = new DOMParser().parseFromString(await svg.text(), "image/svg+xml");
      return {
        pdf: [combined.type, ...new Uint8Array(await combined.arrayBuffer())],
        svg: {
          type: svg.type,
          broken: Boolean(root.querySelector("parsererror")),
          root: root.documentElement.localName,
          size: ["width", "height", "viewBox"].map((name) => root.documentElement.getAttribute(name)),
          paths: root.querySelectorAll("path").length,
        },
      };
    }, pdf);
    const [type, ...bytes] = result.pdf;
    assert.equal(type, "application/pdf");
    const combined = await PDFDocument.load(new Uint8Array(bytes as number[]));
    assert.equal(combined.getPageCount(), 3);
    assert.deepEqual(combined.getPage(2).getSize(), { width: 64, height: 32 });
    assert.deepEqual(result.svg, {
      type: "image/svg+xml",
      broken: false,
      root: "svg",
      size: ["128", "64", "0 0 64 32"],
      paths: result.svg.paths,
    });
    assert.ok(result.svg.paths >= 2);
  });

  test("a textured OBJ becomes a GLB and a USDZ with its texture", async (t) => {
    if (skip) return t.skip(skip);
    const result = await page.evaluate(async () => {
      const { operations } = globalThis as Scope;
      const signal = new AbortController().signal;
      const canvas = new OffscreenCanvas(8, 8);
      const context = canvas.getContext("2d")!;
      context.fillStyle = "#0a0";
      context.fillRect(0, 0, 8, 8);
      const texture = new File([await canvas.convertToBlob({ type: "image/png" })], "Wood.png");
      const obj =
        "mtllib wood.mtl\nv 0 0 0\nv 1 0 0\nv 0 1 0\nv 1 1 0\nvt 0 0\nvt 1 0\nvt 0 1\nvt 1 1\nusemtl wood\nf 1/1 2/2 3/3\nf 2/2 4/4 3/3\n";
      const files = [
        new File([obj], "board.obj"),
        new File(["newmtl wood\nmap_Kd textures\\wood.png\n"], "wood.mtl"),
        texture,
      ];
      const out: Record<string, number[]> = {};
      for (const format of ["glb", "usdz"] as const) {
        const model = await operations.mesh(files, format, signal);
        out[format] = [...new Uint8Array(await model.arrayBuffer())];
      }
      return out;
    });
    const json = glbJson(new Uint8Array(result.glb));
    assert.equal(json.images.length, 1);
    assert.equal(json.accessors[json.meshes[0].primitives[0].attributes.POSITION].count, 6);
    const usdz = unzipSync(new Uint8Array(result.usdz));
    assert.ok(
      Object.keys(usdz).some((name) => /^textures\/.*\.png$/i.test(name)),
      Object.keys(usdz).join(", "),
    );
  });
});
