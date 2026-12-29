import { readFile, writeFile } from "node:fs/promises";
import { imageTask } from "./images.ts";
import type { Plan } from "./plan.ts";

function u32(...values: number[]) {
  const bytes = Buffer.alloc(values.length * 4);
  values.forEach((value, i) => bytes.writeUInt32BE(value, i * 4));
  return bytes;
}

function box(type: string, ...parts: Buffer[]) {
  const payload = Buffer.concat(parts);
  return Buffer.concat([u32(payload.length + 8), Buffer.from(type, "ascii"), payload]);
}

function child(parent: Buffer, name: string, at = 0): Buffer {
  while (at + 8 <= parent.length) {
    const length = parent.readUInt32BE(at);
    if (length < 8 || at + length > parent.length) break;
    if (parent.toString("ascii", at + 4, at + 8) === name) return parent.subarray(at + 8, at + length);
    at += length;
  }
  throw new Error(`The encoded photo has no ${name} box.`);
}

// FFmpeg writes one length-prefixed HEVC sample and its decoder configuration.
// Reference that sample as a primary HEIF image, preserving the original pixels.
function heic(movie: Buffer, width: number, height: number) {
  const sampleTable = ["moov", "trak", "mdia", "minf", "stbl", "stsd"].reduce(
    (parent, type) => child(parent, type),
    movie,
  );
  const config = child(child(sampleTable, "hvc1", 8), "hvcC", 78);
  const sample = child(movie, "mdat");
  const fileType = box("ftyp", Buffer.from("heic"), u32(0), Buffer.from("mif1heic"));
  const item = box("infe", u32(2 << 24, 1 << 16), Buffer.from("hvc1Image\0"));
  const properties = box(
    "ipco",
    box("hvcC", config),
    box("ispe", u32(0, width, height)),
    box("pixi", u32(0), Buffer.from([3, 8, 8, 8])),
  );
  const associations = box("ipma", u32(0, 1), Buffer.from([0, 1, 3, 0x81, 2, 3]));
  const offset = fileType.length + 8;
  const meta = box(
    "meta",
    u32(0),
    box("hdlr", u32(0, 0), Buffer.from("pict"), u32(0, 0, 0), Buffer.from([0])),
    box("pitm", u32(0), Buffer.from([0, 1])),
    box("iloc", u32(0), Buffer.from([0x44, 0, 0, 1, 0, 1, 0, 0, 0, 1]), u32(offset, sample.length)),
    box("iinf", u32(0), Buffer.from([0, 1]), item),
    box("iprp", properties, associations),
  );
  return Buffer.concat([fileType, box("mdat", sample), meta]);
}

// A flattened PSD has an uncompressed composite with one plane per channel.
function photoshop(rgba: Buffer, width: number, height: number) {
  const count = width * height;
  if (rgba.length !== count * 4) throw new Error("Missing Photoshop pixels.");
  const data = Buffer.alloc(40 + rgba.length);
  data.write("8BPS");
  data.writeUInt16BE(1, 4);
  data.writeUInt16BE(4, 12);
  data.writeUInt32BE(height, 14);
  data.writeUInt32BE(width, 18);
  data.writeUInt16BE(8, 22);
  data.writeUInt16BE(3, 24);
  for (let i = 0; i < count; i++) {
    for (let c = 0; c < 4; c++) data[40 + c * count + i] = rgba[i * 4 + c];
  }
  return data;
}

export function intermediate(extension: string) {
  switch (extension) {
    case "svg":
      return "png";
    case "pdf":
      return "jpg";
    case "heic":
      return "mp4";
    case "psd":
      return "rgba";
    default:
      return extension;
  }
}

export async function wrapImage(assets: string, path: string, extension: string, plan: Plan, signal: AbortSignal) {
  const target = path + "." + extension;
  if (extension === "svg") {
    await imageTask(
      assets,
      { task: "write", type: extension, path, target, size: { width: plan.width, height: plan.height } },
      signal,
    );
  } else {
    const data = await readFile(path);
    if (extension === "heic") await writeFile(target, heic(data, plan.width, plan.height));
    else if (extension === "psd") await writeFile(target, photoshop(data, plan.width, plan.height));
    else throw new Error("Unsupported image container.");
  }
  return target;
}
