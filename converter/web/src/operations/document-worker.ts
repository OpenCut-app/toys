/// <reference types="vite/client" />
// PDFs and text recognition, in a worker the page terminates to cancel. The
// WebAssembly and the English model are files of this site, fetched only
// when a conversion needs them.
import { PDFiumLibrary } from "@hyzyla/pdfium";
import pdfiumWasm from "@hyzyla/pdfium/pdfium.wasm?url";
import ocrWasm from "tesseract.js-core/tesseract-core-simd-lstm.wasm?url";
import ocrModel from "@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz?url";
import { pageSizes, pictureDocument, plainText, readPdf, renderPage } from "./document.ts";
import { startOcr, type Ocr } from "./ocr.ts";
import { checkSize, type Bitmap } from "./png.ts";
import { fetchBytes, respond } from "./worker.ts";

export type DocumentTask =
  | { task: "text"; input: Blob; from: "pdf" | "image"; format: "txt" | "docx" }
  | { task: "pages"; pdf: Blob }
  | { task: "render"; pdf: Blob; page: number };

const blobBytes = async (blob: Blob) => new Uint8Array(await blob.arrayBuffer());

async function withPdfium<T>(use: (library: PDFiumLibrary) => Promise<T>) {
  const library = await PDFiumLibrary.init({ wasmUrl: pdfiumWasm });
  try {
    return await use(library);
  } finally {
    library.destroy();
  }
}

async function pixels(png: Blob): Promise<Bitmap> {
  const image = await createImageBitmap(png, { premultiplyAlpha: "none", colorSpaceConversion: "none" }).catch(() => {
    throw new Error("This picture could not be read.");
  });
  try {
    const { width, height } = image;
    checkSize(image);
    const context = new OffscreenCanvas(width, height).getContext("2d");
    if (!context) throw new Error("This browser cannot read pictures in the background.");
    context.drawImage(image, 0, 0);
    const { data } = context.getImageData(0, 0, width, height);
    return { data: new Uint8Array(data.buffer), width, height };
  } finally {
    image.close();
  }
}

async function text(
  { input, from, format }: Extract<DocumentTask, { task: "text" }>,
  progress: (fraction: number) => void,
) {
  let ocr: Ocr | undefined;
  const recognize = async (bitmap: Bitmap) => {
    ocr ??= await startOcr(...(await Promise.all([fetchBytes(ocrWasm), fetchBytes(ocrModel)])));
    return ocr.read(bitmap);
  };
  try {
    if (from === "pdf")
      return await withPdfium(async (library) => readPdf(library, await blobBytes(input), format, recognize, progress));
    const found = await recognize(await pixels(input));
    return format === "docx" ? pictureDocument(found) : plainText([found]);
  } finally {
    ocr?.close();
  }
}

respond<DocumentTask>(async (request, progress) => {
  if (request.task === "text") {
    const type =
      request.format === "docx"
        ? "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
        : "text/plain";
    return new Blob([await text(request, progress)], { type });
  }
  if (request.task === "pages") return withPdfium(async (library) => pageSizes(library, await blobBytes(request.pdf)));
  return withPdfium(async (library) => {
    const { png, width, height } = await renderPage(library, await blobBytes(request.pdf), request.page);
    return { png: new Blob([png], { type: "image/png" }), width, height };
  });
});
