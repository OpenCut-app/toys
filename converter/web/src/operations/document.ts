// PDFs read, rendered and recognized with PDFium and Tesseract, as the
// Raycast extension's document and image workers do it. The caller opens the
// library and starts recognition, so this runs in a browser worker and in Node.
import type { PDFiumLibrary } from "@hyzyla/pdfium";
import { Document, ImageRun, Packer, PageOrientation, Paragraph, TextRun, type ISectionOptions } from "docx";
import { checkSize, encodePng, type Bitmap } from "./png.ts";
import type { PageSize } from "./types.ts";

export type Recognize = (bitmap: Bitmap) => Promise<string>;

// Pages render at twice their size in points, up to 4096 pixels on a side.
const pageScale = (width: number, height: number) => Math.min(2, 4096 / Math.max(height, width));

export async function pageSizes(library: PDFiumLibrary, data: Uint8Array) {
  const document = await library.loadDocument(data);
  try {
    if (!document.getPageCount()) throw new Error("There are no pages in this PDF.");
    const pages: PageSize[] = [];
    for (const page of document.pages()) {
      const { originalWidth, originalHeight } = page.getOriginalSize();
      const scale = pageScale(originalWidth, originalHeight);
      const size = { width: Math.floor(originalWidth * scale), height: Math.floor(originalHeight * scale) };
      checkSize(size);
      pages.push(size);
      page.close();
    }
    return pages;
  } finally {
    document.destroy();
  }
}

export async function renderPage(library: PDFiumLibrary, data: Uint8Array, index: number) {
  const document = await library.loadDocument(data);
  try {
    const count = document.getPageCount();
    if (!count) throw new Error("There are no pages in this PDF.");
    if (!(Number.isInteger(index) && index >= 0 && index < count)) throw new Error("This PDF has no such page.");
    const page = document.getPage(index);
    try {
      const { originalWidth, originalHeight } = page.getOriginalSize();
      const scale = pageScale(originalWidth, originalHeight);
      const rendered = await page.render({ scale, render: "bitmap", renderFormFields: true });
      checkSize(rendered);
      return { png: encodePng(rendered), width: rendered.width, height: rendered.height };
    } finally {
      page.close();
    }
  } finally {
    document.destroy();
  }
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
        data: encodePng(bitmap),
        transformation: {
          width: Math.max(1, Math.round(bitmap.width * ratio)),
          height: Math.max(1, Math.round(bitmap.height * ratio)),
        },
      }),
    ],
  });
}

/** The text of every page, as plain text or a Word document; scanned pages are recognized. */
export async function readPdf(
  library: PDFiumLibrary,
  data: Uint8Array,
  format: "txt" | "docx",
  recognize: Recognize,
  progress?: (fraction: number) => void,
) {
  const sections: ISectionOptions[] = [];
  const textPages: string[] = [];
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
        if (format === "docx") {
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
        progress?.(textPages.length / count);
      } finally {
        page.close();
      }
    }
  } finally {
    document.destroy();
  }
  return format === "docx" ? wordDocument(sections) : plainText(textPages);
}

export async function wordDocument(sections: ISectionOptions[]) {
  if (!sections.length) throw new Error("There are no pages in this PDF.");
  return new Uint8Array(await Packer.toArrayBuffer(new Document({ creator: "OpenCut", sections })));
}

/** The text recognized in a picture, as a Word document with one page. */
export function pictureDocument(text: string) {
  if (!text) throw new Error("No readable text found.");
  return wordDocument([{ children: paragraphs(text) }]);
}

export function plainText(pages: string[]) {
  const text = pages.join("\n\n").trim();
  if (!text) throw new Error("No readable text found.");
  return new TextEncoder().encode(text + "\n");
}
