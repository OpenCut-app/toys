declare module "tesseract.js-core/tesseract-core-simd-lstm.js" {
  export interface Recognizer {
    Init(path: string, language: string, mode: number): number;
    SetImage(pointer: number, width: number, height: number, channels: number, stride: number): void;
    SetSourceResolution(dpi: number): void;
    SetPageSegMode(mode: number): void;
    GetUTF8Text(): string;
    Clear(): void;
    End(): void;
  }
  interface Core {
    FS: { writeFile(path: string, bytes: Uint8Array): void };
    HEAPU8: Uint8Array;
    _malloc(size: number): number;
    _free(pointer: number): void;
    TessBaseAPI: new () => Recognizer;
    destroy(value: Recognizer): void;
  }
  export default function load(options: { wasmBinary: Uint8Array }): Promise<Core>;
}
