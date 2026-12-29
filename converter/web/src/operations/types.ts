// The converters this page runs itself, beside the media backend: browser
// builds of the libraries the Raycast extension uses for the same work. Each
// takes and returns bytes; the page decides nothing here. Only what works in
// the current browser is reported, so the catalog never offers the rest.

/** Host operation names, as the catalog's `Offer.operations` spells them. */
export type OperationName = "markup" | "document" | "ocr" | "mesh" | "trace" | "pdf";

/** Where text comes from: markup to rewrite, a PDF to read, a picture to recognize. */
export type TextSource = "md" | "html" | "pdf" | "image";
export type TextFormat = "txt" | "md" | "html" | "docx";
export type ModelFormat = "glb" | "obj" | "stl" | "fbx" | "usdz";

export interface PageSize {
  width: number;
  height: number;
}

export interface Progress {
  signal: AbortSignal;
  /** Fraction done, from 0 to 1. */
  progress?: (fraction: number) => void;
}

export interface Operations {
  /** What this browser can run, for the catalog. */
  readonly names: OperationName[];
  /**
   * Text from markup, a PDF or a picture (a PNG). `name` is the input's file
   * name without its extension, for a document title.
   */
  text(input: Blob, from: TextSource, format: TextFormat, name: string, options: Progress): Promise<Blob>;
  /** The pages of a PDF, in points scaled to pixels at the renderer's density. */
  pages(pdf: Blob, signal: AbortSignal): Promise<PageSize[]>;
  /** One PDF page, or an SVG picture (page 0), as PNG pixels. */
  render(input: Blob, type: "pdf" | "svg", page: number, signal: AbortSignal): Promise<{ png: Blob } & PageSize>;
  /** One PDF from whole PDFs, kept as they are, and JPEG pages, in order. */
  assemble(parts: { type: "pdf" | "jpeg"; data: Blob }[], signal: AbortSignal): Promise<Blob>;
  /** A color vector tracing of PNG pixels, drawn at `size`. */
  trace(png: Blob, size: PageSize, signal: AbortSignal): Promise<Blob>;
  /**
   * A 3D model in another format. `files` holds the model first, then the
   * files it may refer to by name (materials, textures, binary buffers).
   */
  mesh(files: File[], format: ModelFormat, signal: AbortSignal): Promise<Blob>;
}
