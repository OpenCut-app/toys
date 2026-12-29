/// <reference path="../../../raycast/src/tesseract.d.ts" />
// Text recognition with Tesseract's WebAssembly build, as the Raycast
// extension's document worker does it. The caller supplies the binary and the
// English model, so the same code runs in a browser worker and in Node.
import { gunzipSync } from "fflate";
import loadOcr from "tesseract.js-core/tesseract-core-simd-lstm.js";
import type { Bitmap } from "./png.ts";

export async function startOcr(wasmBinary: Uint8Array, model: Uint8Array) {
  const core = await loadOcr({ wasmBinary });
  // A server may already have undone the model's gzip.
  core.FS.writeFile("/eng.traineddata", model[0] === 0x1f && model[1] === 0x8b ? gunzipSync(model) : model);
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

export type Ocr = Awaited<ReturnType<typeof startOcr>>;
