import jpeg from "jpeg-js";
import { PNG } from "pngjs";

export interface Bitmap {
  width: number;
  height: number;
  data: Uint8Array;
}

export function checkPixels(width: number, height: number) {
  if (!width || !height || width * height > 32_000_000)
    throw new Error("Choose an image with up to 32 million pixels.");
}

// Only read the orientation field in the first TIFF directory. The JPEG
// decoder exposes the bytes following the EXIF marker, including its padding.
function orientation(exif?: Uint8Array) {
  if (!exif || exif.length < 10) return 1;
  const offset = exif[0] === 0 ? 1 : 0;
  const view = new DataView(exif.buffer, exif.byteOffset + offset, exif.length - offset);
  const little = view.getUint16(0) === 0x4949;
  if (view.getUint16(2, little) !== 42) return 1;
  const start = view.getUint32(4, little);
  if (start + 2 > view.byteLength) return 1;
  const end = Math.min(view.byteLength, start + 2 + view.getUint16(start, little) * 12);
  for (let i = start + 2; i + 12 <= end; i += 12) {
    if (view.getUint16(i, little) === 0x112 && view.getUint16(i + 2, little) === 3)
      return view.getUint16(i + 8, little);
  }
  return 1;
}

function orient(image: Bitmap, id: number): Bitmap {
  if (id < 2 || id > 8) return image;
  const swap = id >= 5;
  const width = swap ? image.height : image.width;
  const height = swap ? image.width : image.height;
  const mirrorX = [2, 3, 6, 7].includes(id),
    mirrorY = [3, 4, 7, 8].includes(id);
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < image.height; y++) {
    for (let x = 0; x < image.width; x++) {
      const u = swap ? y : x,
        v = swap ? x : y;
      const to = ((mirrorY ? height - v - 1 : v) * width + (mirrorX ? width - u - 1 : u)) * 4;
      const from = (y * image.width + x) * 4;
      for (let c = 0; c < 4; c++) data[to + c] = image.data[from + c];
    }
  }
  return { data, width, height };
}

export function decodeRaster(bytes: Buffer, autoRotate = false): Bitmap {
  if (bytes.length >= 24 && bytes.toString("ascii", 1, 4) === "PNG") {
    checkPixels(bytes.readUInt32BE(16), bytes.readUInt32BE(20));
    return PNG.sync.read(bytes);
  }
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) throw new Error("The picture isn't a valid PNG or JPEG.");
  const image: Bitmap & { exifBuffer?: Uint8Array } = jpeg.decode(bytes, {
    maxResolutionInMP: 32,
    maxMemoryUsageInMB: 360,
  });
  return autoRotate ? orient(image, orientation(image.exifBuffer)) : image;
}
