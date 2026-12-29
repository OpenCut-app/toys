import { readFile, writeFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { parentPort, workerData } from "node:worker_threads";
import type { Dimensions, ImageInfo, ImageTask } from "./images.ts";
import { asPng, animatedWebp } from "./animation.ts";

function checkSize({ width, height }: Dimensions) {
  if (!(width >= 1 && height >= 1 && width * height <= 64000000))
    throw new Error("Choose a picture with up to 64 million pixels.");
}

async function systemFonts() {
  const folder = process.env.SystemRoot;
  const fonts =
    process.platform === "win32" && folder
      ? ["arial.ttf", "arialbd.ttf", "times.ttf", "consola.ttf"].map((name) => join(folder, "Fonts", name))
      : process.platform === "darwin"
        ? ["Arial.ttf", "Arial Bold.ttf", "Times New Roman.ttf", "Courier New.ttf"].map((name) =>
            join("/System/Library/Fonts/Supplemental", name),
          )
        : ["DejaVuSans.ttf", "DejaVuSerif.ttf", "DejaVuSansMono.ttf"].map((name) =>
            join("/usr/share/fonts/truetype/dejavu", name),
          );
  const buffers = await Promise.all(fonts.map((name) => readFile(name).catch(() => undefined)));
  return buffers.flatMap((data) => (data ? [data] : []));
}

async function svg(input: Buffer, target?: string) {
  const { Resvg, initWasm } = await import("@resvg/resvg-wasm");
  await initWasm(await readFile(join(__dirname, "resvg.wasm")));
  const data = input[0] === 31 && input[1] === 139 ? gunzipSync(input, { maxOutputLength: 64000000 }) : input;
  const fontBuffers = data.includes("<text") ? await systemFonts() : [];
  const svg = new Resvg(data, {
    font: { fontBuffers, defaultFontFamily: process.platform === "linux" ? "DejaVu Sans" : "Arial" },
  });
  try {
    const { width, height } = svg;
    checkSize({ width, height });
    if (target) {
      const rendered = svg.render();
      try {
        await writeFile(target, rendered.asPng());
      } finally {
        rendered.free();
      }
    }
    return { width, height };
  } finally {
    svg.free();
  }
}

async function pdf(data: Buffer, target?: string, index = 0) {
  const { PDFiumLibrary } = await import("@hyzyla/pdfium");
  const lib = await PDFiumLibrary.init({ wasmBinary: await readFile(join(__dirname, "pdfium.wasm")) });
  try {
    const document = await lib.loadDocument(data);
    try {
      if (!document.getPageCount()) throw new Error("There are no pages in this PDF.");
      if (target) {
        const page = document.getPage(index);
        try {
          const { originalWidth, originalHeight } = page.getOriginalSize();
          const scale = Math.min(2, 4096 / Math.max(originalHeight, originalWidth));
          const rendered = await page.render({ scale, render: "bitmap", renderFormFields: true });
          checkSize(rendered);
          await writeFile(target, asPng(rendered));
          return { width: rendered.width, height: rendered.height };
        } finally {
          page.close();
        }
      }
      const pages: Dimensions[] = [];
      for (const page of document.pages()) {
        const { originalWidth, originalHeight } = page.getOriginalSize();
        const scale = Math.min(2, 4096 / Math.max(originalHeight, originalWidth));
        const dims = { width: Math.floor(originalWidth * scale), height: Math.floor(originalHeight * scale) };
        checkSize(dims);
        pages.push(dims);
        page.close();
      }
      return { ...pages[0], pages };
    } finally {
      document.destroy();
    }
  } finally {
    lib.destroy();
  }
}

async function readInput(path: string) {
  if ((await stat(path)).size > 256_000_000) throw new Error("This image or document exceeds the 256 MB input limit.");
  return readFile(path);
}

async function processImage(request: ImageTask): Promise<ImageInfo> {
  if (request.task === "pdf") {
    const { PDFDocument } = await import("pdf-lib");
    const document = await PDFDocument.create();
    for (const { type, path } of request.parts) {
      if (type === "pdf") {
        const source = await PDFDocument.load(await readInput(path));
        const pages = await document.copyPages(source, source.getPageIndices());
        for (const page of pages) document.addPage(page);
        continue;
      }
      const photo = await document.embedJpg(await readFile(path));
      const page = document.addPage([photo.width, photo.height]);
      page.drawImage(photo);
      // Release the JPEG embedder before reading the next photo.
      await photo.embed();
    }
    await writeFile(request.target, await document.save());
    return document.getPage(0).getSize();
  }
  const data = await readInput(request.path);
  const { target, type } = request;
  if (request.task === "read") {
    if (type === "svg") return svg(data, target);
    if (type === "pdf") return pdf(data, target, request.page);
    return animatedWebp(data, join(__dirname, "webp_dec.wasm"), target);
  }

  const { convertBuffer } = await import("@visioncortex/vtracer");
  const width = data.readUInt32BE(16),
    height = data.readUInt32BE(20);
  const vector = convertBuffer(data, { preset: "poster", optimize: 1 });
  // Trace on a bounded raster. The SVG viewport keeps the requested dimensions.
  const viewport = `width="${request.size.width}" height="${request.size.height}" viewBox="0 0 ${width} ${height}"`;
  await writeFile(request.target, vector.replace(`width="${width}" height="${height}"`, viewport));
  return { width, height };
}

void processImage(workerData).then((info) => parentPort!.postMessage(info));
