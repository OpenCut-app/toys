// A color vector tracing of a PNG with vtracer, with the parameters of the
// Raycast extension's image worker. `vectorize` is vtracer's encoded-image entry.
import type { PageSize } from "./types.ts";

export type Vectorize = (png: Uint8Array, options: object) => string;

export function traceSvg(vectorize: Vectorize, png: Uint8Array, size: PageSize) {
  const header = new DataView(png.buffer, png.byteOffset, png.byteLength);
  const width = header.getUint32(16),
    height = header.getUint32(20);
  const vector = vectorize(png, { preset: "poster", optimize: 1 });
  // Trace on a bounded raster. The SVG viewport keeps the requested dimensions.
  const viewport = `width="${size.width}" height="${size.height}" viewBox="0 0 ${width} ${height}"`;
  return vector.replace(`width="${width}" height="${height}"`, viewport);
}
