// The page's own converters, beside the media backend. Each library loads
// only when a conversion needs it; PDFium, Tesseract, pdf-lib and vtracer run
// in workers, and markup, SVG pictures and 3D models on the page, which has
// the DOM they draw with. Nothing is reported that this browser cannot run.
import type { DocumentTask } from "./document-worker.ts";
import type { ImageTask } from "./image-worker.ts";
import type { OperationName, Operations, PageSize } from "./types.ts";
import { run } from "./worker.ts";

export type * from "./types.ts";

const documents = () => new Worker(new URL("./document-worker.ts", import.meta.url), { type: "module" });
const images = () => new Worker(new URL("./image-worker.ts", import.meta.url), { type: "module" });

// The smallest module with a SIMD instruction; Tesseract's build needs SIMD.
const simd = new Uint8Array([
  0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11,
]);

function supported(): OperationName[] {
  const wasm = typeof WebAssembly === "object" && WebAssembly.validate(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]));
  const workers = typeof Worker === "function";
  const page = typeof document === "object" && typeof createImageBitmap === "function";
  const pixels = typeof OffscreenCanvas === "function" && typeof createImageBitmap === "function";
  let evaluates = false;
  try {
    // vtracer's bindings are run from source; a content policy may forbid that.
    evaluates = new Function("return true")() as boolean;
  } catch {}
  const names: OperationName[] = ["markup"];
  if (wasm && workers) names.push("document");
  if (wasm && workers && pixels && WebAssembly.validate(simd)) names.push("ocr");
  if (page) names.push("mesh");
  if (wasm && workers && evaluates) names.push("trace");
  if (workers) names.push("pdf");
  return names;
}

const unsupported = () => new Error("This browser cannot run that conversion.");

export async function createOperations(): Promise<Operations> {
  const names = supported();
  const can = (name: OperationName) => {
    if (!names.includes(name)) throw unsupported();
  };
  return {
    names,
    async text(input, from, format, name, { signal, progress }) {
      signal.throwIfAborted();
      if (from === "md" || from === "html") {
        can("markup");
        const type = { txt: "text/plain", md: "text/markdown", html: "text/html", docx: "" }[format];
        if (!type) throw new Error("Choose another text format.");
        // A file already in that format is kept as it is.
        if (from === format) return new Blob([input], { type });
        const { convertMarkup } = await import("../../../raycast/src/markup.ts");
        return new Blob([convertMarkup(await input.text(), from, format as "md" | "html" | "txt", name)], { type });
      }
      can(from === "pdf" ? "document" : "ocr");
      if (format !== "txt" && format !== "docx") throw new Error("Choose another text format.");
      const task: DocumentTask = { task: "text", input, from, format };
      return run<Blob>(documents, task, signal, progress);
    },
    async pages(pdf, signal) {
      can("document");
      return run<PageSize[]>(documents, { task: "pages", pdf } satisfies DocumentTask, signal);
    },
    async render(input, type, page, signal) {
      if (type === "svg") {
        if (typeof document !== "object") throw unsupported();
        signal.throwIfAborted();
        const { renderSvg } = await import("./svg.ts");
        return renderSvg(input, signal);
      }
      can("document");
      return run<{ png: Blob } & PageSize>(
        documents,
        { task: "render", pdf: input, page } satisfies DocumentTask,
        signal,
      );
    },
    async assemble(parts, signal) {
      can("pdf");
      return run<Blob>(images, { task: "pdf", parts } satisfies ImageTask, signal);
    },
    async trace(png, size, signal) {
      can("trace");
      return run<Blob>(images, { task: "trace", png, size } satisfies ImageTask, signal);
    },
    async mesh(files, format, signal) {
      can("mesh");
      signal.throwIfAborted();
      const { convertModel } = await import("./mesh.ts");
      return convertModel(files, format, signal);
    },
  };
}
