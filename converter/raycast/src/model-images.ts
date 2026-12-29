// Three's file loaders and writers use a small subset of browser image APIs.
// These adapters run only inside the model worker. No renderer or GPU needed.
import jpeg from "jpeg-js";
import { PNG } from "pngjs";

import { checkPixels, decodeRaster } from "./raster.ts";

class TexturePixels extends EventTarget {
  width = 0;
  height = 0;
  pixels: Uint8Array = new Uint8Array();
  complete = false;
  set src(url: string) {
    fetch(url)
      .then((response) => response.blob())
      .then(decode)
      .then(
        (pixels) => {
          this.width = pixels.width;
          this.height = pixels.height;
          this.pixels = pixels.pixels;
          this.complete = true;
          this.dispatchEvent(new Event("load"));
        },
        () => this.dispatchEvent(new Event("error")),
      );
  }
  close() {}
}

async function decode(blob: Blob) {
  const bytes = Buffer.from(await blob.arrayBuffer());
  const pixels = new TexturePixels();
  const decoded = decodeRaster(bytes);
  pixels.width = decoded.width;
  pixels.height = decoded.height;
  pixels.pixels = decoded.data;
  return pixels;
}

class TextureCanvas extends TexturePixels {
  flipped = false;
  getContext() {
    return this;
  }
  translate() {}
  scale(_x: number, y: number) {
    this.flipped = y < 0;
  }
  getImageData() {
    this.init();
    return { data: new Uint8ClampedArray(this.pixels), width: this.width, height: this.height };
  }
  putImageData(image: { data: Uint8ClampedArray }) {
    this.pixels = new Uint8Array(image.data);
  }
  private init() {
    this.width = Math.floor(this.width);
    this.height = Math.floor(this.height);
    checkPixels(this.width, this.height);
    if (this.pixels.length !== this.width * this.height * 4) this.pixels = new Uint8Array(this.width * this.height * 4);
  }
  drawImage(image: TexturePixels) {
    this.init();
    checkPixels(image.width, image.height);
    if (!this.flipped && image.width === this.width && image.height === this.height) {
      this.pixels.set(image.pixels);
      return;
    }
    for (let y = 0; y < this.height; y++) {
      const row = Math.floor(((this.flipped ? this.height - y - 1 : y) * image.height) / this.height);
      for (let x = 0; x < this.width; x++) {
        const input = (row * image.width + Math.floor((x * image.width) / this.width)) * 4;
        const output = (y * this.width + x) * 4;
        for (let channel = 0; channel < 4; channel++) this.pixels[output + channel] = image.pixels[input + channel];
      }
    }
  }
  toBlob(done: (result: Blob) => void, mime = "image/png") {
    const { width, height, pixels: data } = this;
    const png = mime !== "image/jpeg";
    const bytes = png
      ? PNG.sync.write(Object.assign(new PNG({ width, height }), { data: Buffer.from(data) }))
      : jpeg.encode({ width, height, data: Buffer.from(data) }, 95).data;
    done(new Blob([new Uint8Array(bytes)], { type: png ? "image/png" : "image/jpeg" }));
  }
}

class BinaryReader {
  result?: ArrayBuffer;
  onloadend?: () => void;
  async readAsArrayBuffer(blob: Blob) {
    this.result = await blob.arrayBuffer();
    this.onloadend?.();
  }
}

export function prepareModelImages() {
  const nativeFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    if (!/^(data:|blob:nodedata:)/i.test(url)) throw new Error("Models can use only local resources.");
    return nativeFetch(input, init);
  };
  Object.assign(globalThis, {
    self: globalThis,
    window: { innerWidth: 1024, innerHeight: 768, URL },
    FileReader: BinaryReader,
    ImageBitmap: TexturePixels,
    HTMLImageElement: TexturePixels,
    HTMLCanvasElement: TextureCanvas,
    createImageBitmap: decode,
    ImageData: class {
      data: Uint8ClampedArray;
      constructor(data: Uint8ClampedArray) {
        this.data = data;
      }
    },
    ProgressEvent: class extends Event {
      constructor(type: string, fields: ProgressEventInit) {
        super(type);
        Object.assign(this, fields);
      }
    },
    document: {
      createElementNS: () => new TexturePixels(),
      createElement: () => new TextureCanvas(),
    },
  });
}
