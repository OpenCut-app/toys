export type OperationName = "markup" | "document" | "ocr" | "mesh" | "trace" | "pdf";

export type TextSource = "md" | "html" | "pdf" | "image";
export type TextFormat = "txt" | "md" | "html" | "docx";
export type ModelFormat = "glb" | "obj" | "stl" | "fbx" | "usdz";

export interface PageSize {
  width: number;
  height: number;
}

export interface Progress {
  signal: AbortSignal;
  progress?: (fraction: number) => void;
}

export interface Operations {
  readonly names: OperationName[];
  text(input: Blob, from: TextSource, format: TextFormat, name: string, options: Progress): Promise<Blob>;
  pages(pdf: Blob, signal: AbortSignal): Promise<PageSize[]>;
  render(input: Blob, type: "pdf" | "svg", page: number, signal: AbortSignal): Promise<{ png: Blob } & PageSize>;
  assemble(parts: { type: "pdf" | "jpeg"; data: Blob }[], signal: AbortSignal): Promise<Blob>;
  trace(png: Blob, size: PageSize, signal: AbortSignal): Promise<Blob>;
  mesh(files: File[], format: ModelFormat, signal: AbortSignal): Promise<Blob>;
}
