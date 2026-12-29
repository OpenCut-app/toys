// The page's menu is the engine's answer for the offer: what the backend
// writes and the operations the page runs, nothing else.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { support, type Capabilities } from "../../../../core/media/coding.ts";
import { createCatalog } from "../../host/engine.ts";

const path = fileURLToPath(new URL("../public/convert.wasm", import.meta.url));
const missing = existsSync(path) ? false : "public/convert.wasm is missing (npm run engine, or copy ../raycast/assets/convert.wasm)";

const media: Capabilities = {
  read: [support("mp4", { video: ["h264"], audio: ["aac"] }), support("png", { image: ["png"] })],
  write: [
    support("webm", { video: ["vp9"], audio: ["opus"] }),
    support("wav", { audio: ["pcm_s16le"] }),
    support("png", { image: ["png"] }),
  ],
  pictures: ["stream", "still"],
};

const stereo = { index: 0, channels: 2, sampleRate: 44100 };

test("only what the backend writes is offered", { skip: missing }, () => {
  const catalog = createCatalog(new WebAssembly.Module(readFileSync(path)), { media, operations: [] });
  const ids = (kind: "video" | "image" | "audio", sound: boolean) =>
    [...catalog.outputs({ kind, sound: sound ? stereo : undefined }).keys()].sort();
  assert.deepEqual(ids("video", true), ["png", "wav", "webm"]);
  assert.deepEqual(ids("image", false), ["png", "webm"]);
  assert.deepEqual(ids("audio", true), ["wav"]);
  // Nothing the page cannot run: no text, PDFs, traced SVG or 3D models.
  assert.deepEqual([...catalog.outputs({ kind: "markup" }).keys()], []);
});

test("the page's own operations add their formats", { skip: missing }, () => {
  const catalog = createCatalog(new WebAssembly.Module(readFileSync(path)), { media, operations: ["markup", "trace", "pdf"] });
  assert.deepEqual([...catalog.outputs({ kind: "markup" }).keys()].sort(), ["html", "md", "txt"]);
  const pictures = [...catalog.outputs({ kind: "image" }).keys()];
  assert.ok(pictures.includes("svg") && !pictures.includes("pdf"), "PDF pages are JPEG, which this backend does not write");
  assert.ok(!pictures.includes("txt"), "no OCR without the ocr operation");
});
