// One PDF from whole PDFs and JPEG photos, with pdf-lib, as the Raycast
// extension's image worker does it.
import { PDFDocument } from "pdf-lib";

export type Part = { type: "pdf" | "jpeg"; data: Blob };

async function bytes(blob: Blob) {
  if (blob.size > 256_000_000) throw new Error("This image or document exceeds the 256 MB input limit.");
  return new Uint8Array(await blob.arrayBuffer());
}

export async function assemble(parts: Part[]) {
  const document = await PDFDocument.create();
  for (const { type, data } of parts) {
    if (type === "pdf") {
      const source = await PDFDocument.load(await bytes(data));
      const pages = await document.copyPages(source, source.getPageIndices());
      for (const page of pages) document.addPage(page);
      continue;
    }
    const photo = await document.embedJpg(await bytes(data));
    const page = document.addPage([photo.width, photo.height]);
    page.drawImage(photo);
    // Release the JPEG embedder before reading the next photo.
    await photo.embed();
  }
  if (!document.getPageCount()) throw new Error("There are no pages to combine.");
  return new Blob([(await document.save()) as Uint8Array<ArrayBuffer>], { type: "application/pdf" });
}
