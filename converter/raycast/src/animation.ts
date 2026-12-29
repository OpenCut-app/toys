import { open } from "node:fs/promises";
import { crc32, deflateSync } from "node:zlib";
import type { Dimensions } from "./images.ts";

function u32(...numbers: number[]) {
  const b = Buffer.alloc(numbers.length * 4);
  numbers.forEach((v, i) => b.writeUInt32BE(v, i * 4));
  return b;
}

function chunk(name: string, ...data: Uint8Array[]) {
  const bytes = Buffer.concat([Buffer.from(name), ...data]);
  return Buffer.concat([u32(bytes.length - 4), bytes, u32(crc32(bytes))]);
}

function header({ width, height }: Dimensions) {
  return Buffer.concat([
    Buffer.from("89504e470d0a1a0a", "hex"),
    chunk("IHDR", u32(width, height), Buffer.from([8, 6, 0, 0, 0])),
  ]);
}

function rows(rgba: Uint8Array, width: number, height: number) {
  const stride = width * 4;
  if (rgba.byteLength !== stride * height) throw new Error("The image has inconsistent dimensions.");
  const scan = Buffer.alloc((stride + 1) * height);
  for (let row = 0; row < height; row++)
    scan.set(rgba.subarray(row * stride, (row + 1) * stride), row * (stride + 1) + 1);
  return deflateSync(scan, { level: 1 });
}

export function asPng(page: Dimensions & { data: Uint8Array }) {
  return Buffer.concat([header(page), chunk("IDAT", rows(page.data, page.width, page.height)), chunk("IEND")]);
}

function field(data: Buffer, at: number) {
  return data.readUIntLE(at, 3);
}

interface Frame extends Dimensions {
  x: number;
  y: number;
  ms: number;
  flags: number;
  payload: Buffer;
}

function parseWebP(data: Buffer) {
  if (data.toString("ascii", 0, 4) !== "RIFF" || data.toString("ascii", 8, 16) !== "WEBPVP8X")
    throw new Error("Invalid animated WebP.");
  const width = 1 + field(data, 24),
    height = 1 + field(data, 27);
  if (width * height > 64_000_000) throw new Error("The animation exceeds 64 megapixels.");
  const frames: Frame[] = [];
  let durationMs = 0;
  for (let i = 12; i + 8 <= data.length;) {
    const size = data.readUInt32LE(i + 4);
    const start = i + 8;
    if (start + size > data.length) throw new Error("The animated WebP is incomplete.");
    if (data.toString("ascii", i, i + 4) === "ANMF") {
      const frame = data.subarray(start, start + size);
      const w = field(frame, 6) + 1,
        h = field(frame, 9) + 1;
      const x = field(frame, 0) * 2,
        y = field(frame, 3) * 2;
      if (x + w > width || y + h > height || frame.length < 24) throw new Error("Invalid WebP frame.");
      const ms = field(frame, 12) || 10;
      frames.push({ x, y, width: w, height: h, ms, flags: frame[15], payload: frame.subarray(16) });
      durationMs += ms;
    }
    i = start + size + (size & 1);
  }
  if (!frames.length) throw new Error("The animation contains no frames.");
  return { frames, width, height, durationMs };
}

// Each ANMF rectangle contains an independent VP8/VP8L still. Keep its alpha
// chunk and let FFmpeg's APNG decoder composite the rectangles in order.
function webpStill(frame: Frame) {
  const vp8x = Buffer.alloc(18);
  vp8x.write("VP8X");
  vp8x.writeUInt32LE(10, 4);
  vp8x[8] = 16;
  vp8x.writeUIntLE(frame.width - 1, 12, 3);
  vp8x.writeUIntLE(frame.height - 1, 15, 3);
  const riff = Buffer.from("RIFF....WEBP");
  riff.writeUInt32LE(4 + vp8x.length + frame.payload.length, 4);
  return Buffer.concat([riff, vp8x, frame.payload]);
}

export async function animatedWebp(data: Buffer, wasm: string, target?: string) {
  const { frames, width, height, durationMs } = parseWebP(data);
  const info = { width, height, durationMs, frames: frames.length };
  if (!target) return info;
  const { default: decode, init } = await import("@jsquash/webp/decode.js");
  const { readFile } = await import("node:fs/promises");
  await init({ wasmBinary: await readFile(wasm) });
  const file = await open(target, "wx");
  try {
    await file.writeFile(Buffer.concat([header(info), chunk("acTL", u32(frames.length, 1))]));
    let seq = 0;
    for (const frame of frames) {
      const bytes = webpStill(frame);
      const image = await decode(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
      let { x, y, width: w, height: h } = frame;
      if (image.width !== w || image.height !== h) throw new Error("Invalid WebP rectangle.");
      let rgba = new Uint8Array(image.data.buffer, image.data.byteOffset, image.data.byteLength);
      const first = seq === 0;
      if (first && (w !== width || h !== height)) {
        const full = new Uint8Array(width * height * 4);
        for (let row = 0; row < h; row++)
          full.set(rgba.subarray(row * w * 4, (row + 1) * w * 4), ((row + y) * width + x) * 4);
        rgba = full;
        x = y = 0;
        w = width;
        h = height;
      }
      const timing = Buffer.alloc(6);
      const denominator = Math.max(1, Math.min(1000, Math.floor(65535000 / frame.ms)));
      timing.writeUInt16BE(Math.round((frame.ms * denominator) / 1000), 0);
      timing.writeUInt16BE(denominator, 2);
      timing[4] = frame.flags & 1;
      timing[5] = first || frame.flags & 2 ? 0 : 1;
      const pixels = rows(rgba, w, h);
      await file.writeFile(chunk("fcTL", u32(seq++, w, h, x, y), timing));
      await file.writeFile(first ? chunk("IDAT", pixels) : chunk("fdAT", u32(seq++), pixels));
    }
    await file.writeFile(chunk("IEND"));
  } finally {
    await file.close();
  }
  return info;
}
