import { readFile, writeFile } from "node:fs/promises";
import { join, parse } from "node:path";
import { gunzipSync } from "node:zlib";
import { parentPort, workerData } from "node:worker_threads";
import { PDFiumLibrary } from "@hyzyla/pdfium";
import { Document, Packer, Paragraph, TextRun, ImageRun, PageOrientation, type ISectionOptions } from "docx";
import { decodeRaster, type Bitmap } from "./raster.ts";
import loadOcr from "tesseract.js-core/tesseract-core-simd-lstm.js";
import { asPng } from "./animation.ts";
import { convertMarkup } from "./markup.ts";

type DocumentRequest = { path: string; target: string } & (
  { input: "pdf" | "image"; format: "docx" | "txt" } | { input: "html" | "md"; format: "html" | "md" | "txt" }
);

async function startOcr() {
  const core = await loadOcr({ wasmBinary: await readFile(join(__dirname, "ocr.wasm")) });
  core.FS.writeFile("/eng.traineddata", gunzipSync(await readFile(join(__dirname, "eng.traineddata.gz"))));
  const reader = new core.TessBaseAPI();
  if (reader.Init("/", "eng", 1) !== 0) throw new Error("Cannot load the text recognition model.");
  return {
    read({ data, width, height }: Bitmap) {
      if (!width || !height || data.length !== width * height * 4 || width * height > 32000000)
        throw new Error("This picture is too large for text recognition.");
      const pointer = core._malloc(data.length);
      if (!pointer) throw new Error("Not enough memory to read this page.");
      try {
        // Blend transparent pixels against paper, so a black-on-transparent
        // screenshot doesn't turn into an entirely black page.
        const pixels = core.HEAPU8.subarray(pointer, pointer + data.length);
        pixels.set(data);
        for (let i = 3; i < data.length; i += 4) {
          if (pixels[i] === 255) continue;
          const alpha = pixels[i] / 255;
          for (let offset = 1; offset <= 3; offset++)
            pixels[i - offset] = Math.round(255 + (pixels[i - offset] - 255) * alpha);
          pixels[i] = 255;
        }
        reader.SetImage(pointer, width, height, 4, width * 4);
        reader.SetSourceResolution(200);
        reader.SetPageSegMode(3);
        let text = reader.GetUTF8Text().trim();
        if (!text) {
          reader.SetPageSegMode(6);
          text = reader.GetUTF8Text().trim();
        }
        return text;
      } finally {
        reader.Clear();
        core._free(pointer);
      }
    },
    close() {
      reader.End();
      core.destroy(reader);
    },
  };
}

function paragraphs(value: string) {
  return value.split(/\r?\n/).map(
    (line) =>
      new Paragraph({
        spacing: { after: 0, line: 240 },
        children: [new TextRun({ text: line, size: 21, font: "Calibri" })],
      }),
  );
}

function illustration(bitmap: Bitmap, maxWidth: number, maxHeight: number) {
  const ratio = Math.min(1, maxWidth / bitmap.width, maxHeight / bitmap.height);
  return new Paragraph({
    children: [
      new ImageRun({
        type: "png",
        data: asPng(bitmap),
        transformation: {
          width: Math.max(1, Math.round(bitmap.width * ratio)),
          height: Math.max(1, Math.round(bitmap.height * ratio)),
        },
      }),
    ],
  });
}

async function convertDocument(request: DocumentRequest) {
  let ocr: Awaited<ReturnType<typeof startOcr>> | undefined;
  const recognize = async (bitmap: Bitmap) => {
    ocr ??= await startOcr();
    return ocr.read(bitmap);
  };
  const sections: ISectionOptions[] = [];
  const textPages: string[] = [];
  try {
    const data = await readFile(request.path);
    if (request.input === "html" || request.input === "md") {
      if (request.input === request.format) return writeFile(request.target, data, { flag: "wx" });
      textPages.push(convertMarkup(data.toString("utf8"), request.input, request.format, parse(request.path).name));
    } else if (request.input === "image") {
      textPages.push(await recognize(decodeRaster(data, true)));
    } else {
      const library = await PDFiumLibrary.init({ wasmBinary: await readFile(join(__dirname, "pdfium.wasm")) });
      try {
        const document = await library.loadDocument(data);
        try {
          const count = document.getPageCount();
          for (const page of document.pages()) {
            try {
              const { originalWidth, originalHeight } = page.getOriginalSize();
              let text = page
                .getText()
                .replace(/\r\n?/g, "\n")
                .replace(/(?![\t\n])\p{Cc}/gu, "")
                .trim();
              let scan: Bitmap | undefined;
              if (!text) {
                scan = await page.render({
                  scale: Math.min(3, 4600 / Math.max(originalHeight, originalWidth)),
                  renderFormFields: true,
                  render: "bitmap",
                });
                text = await recognize(scan);
              }
              textPages.push(text);
              if (request.format === "docx") {
                const landscape = originalWidth > originalHeight;
                const width = Math.min(1584, Math.max(360, originalWidth));
                const height = Math.min(1584, Math.max(360, originalHeight));
                const children = text ? paragraphs(text) : [];
                const imageWidth = ((width - 72) * 4) / 3;
                const imageHeight = ((height - 90) * 4) / 3;
                if (scan && !text) children.push(illustration(scan, imageWidth, imageHeight));
                if (!scan) {
                  for (const object of page.objects()) {
                    if (object.type !== "image") continue;
                    const picture = await object.render();
                    if (picture.width && picture.height) children.push(illustration(picture, imageWidth, imageHeight));
                  }
                }
                sections.push({
                  properties: {
                    page: {
                      size: {
                        width: Math.round(Math.min(width, height) * 20),
                        height: Math.round(Math.max(width, height) * 20),
                        orientation: landscape ? PageOrientation.LANDSCAPE : PageOrientation.PORTRAIT,
                      },
                      margin: { top: 720, right: 720, bottom: 720, left: 720 },
                    },
                  },
                  children,
                });
              }
              parentPort!.postMessage({ progress: textPages.length / count });
            } finally {
              page.close();
            }
          }
        } finally {
          document.destroy();
        }
      } finally {
        library.destroy();
      }
    }
    if (request.format === "docx") {
      if (!sections.length) throw new Error("There are no pages in this PDF.");
      await writeFile(request.target, await Packer.toBuffer(new Document({ creator: "OpenCut", sections })), {
        flag: "wx",
      });
    } else {
      const text = textPages.join("\n\n").trim();
      if (!text) throw new Error("No readable text found.");
      await writeFile(request.target, text + "\n", { flag: "wx" });
    }
  } finally {
    ocr?.close();
  }
}

void convertDocument(workerData).then(() => parentPort!.postMessage({ done: true }));
