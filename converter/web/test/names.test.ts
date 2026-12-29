import assert from "node:assert/strict";
import { test } from "node:test";
import type { Format } from "../../host/engine.ts";
import { pickFrame, features } from "../src/frame.ts";
import { baseName, grouped, hintFor, outputCount, pageName, parseHeight, parseLimit, uniqueName } from "../src/names.ts";

const format = (id: string, kind: Format["kind"], aliases: string[] = []): Format => ({
  id,
  kind,
  aliases,
  encodings: [],
  setting: "",
  motion: false,
  suffixes: [],
});

test("formats are grouped by kind, in the catalog's order, and found by name or alias", () => {
  const formats = [format("webp", "image"), format("mp4", "video"), format("png", "image"), format("md", "document", ["markdown"])];
  assert.deepEqual(
    grouped(formats).map((group) => [group.title, group.formats.map((f) => f.id)]),
    [
      ["Images", ["webp", "png"]],
      ["Video", ["mp4"]],
      ["Documents", ["md"]],
    ],
  );
  assert.deepEqual(grouped(formats, "MARKDOWN").flatMap((group) => group.formats.map((f) => f.id)), ["md"]);
  assert.deepEqual(grouped(formats, "avi"), []);
});

test("a file's name chooses the page's own readers", () => {
  assert.deepEqual(hintFor("Notes.MD"), { kind: "markup", reader: "md" });
  assert.deepEqual(hintFor("page.htm"), { kind: "markup", reader: "html" });
  assert.deepEqual(hintFor("scan.pdf"), { kind: "document", reader: "pdf" });
  assert.deepEqual(hintFor("logo.svg"), { kind: "image", reader: "svg" });
  assert.deepEqual(hintFor("chair.glb"), { kind: "model" });
  // Media is judged by its bytes, never its name.
  assert.deepEqual(hintFor("clip.mp4"), {});
  assert.deepEqual(hintFor("README"), {});
});

test("output names keep the input's name and never collide", () => {
  assert.equal(baseName("holiday.final.mov"), "holiday.final");
  assert.equal(baseName(".env"), ".env");
  const taken = new Set<string>();
  assert.deepEqual(
    ["a.wav", "a.wav", "A.WAV", "b.wav"].map((name) => uniqueName(name, taken)),
    ["a.wav", "a (2).wav", "A (3).WAV", "b.wav"],
  );
  assert.equal(pageName("report", 0, 12), "report - 01");
  assert.equal(pageName("report", 0, 1), "report");
});

test("only a PDF combines several inputs", () => {
  assert.equal(outputCount({ id: "pdf" }, 3), 1);
  assert.equal(outputCount({ id: "pdf" }, 1), 1);
  assert.equal(outputCount({ id: "png" }, 3), 3);
});

test("limits are read the way the Raycast extension reads them", () => {
  assert.equal(parseLimit("10 MB"), 10_000_000);
  assert.equal(parseLimit("1.5gb"), 1_500_000_000);
  assert.throws(() => parseLimit("ten"), /file size/);
  assert.equal(parseHeight("720p"), 720);
  assert.throws(() => parseHeight("0"), /height/);
});

test("a still prefers the look that recurs over a blank or a flash", () => {
  const plain = (value: number) => new Uint8Array(64 * 36).fill(value);
  const textured = (seed: number) => Uint8Array.from({ length: 64 * 36 }, (_, i) => 60 + ((i * 7 + seed) % 120));
  const frames = [plain(0), textured(1), textured(2), plain(255), textured(3)];
  const best = pickFrame(frames.map((gray, index) => ({ ...features(gray), frame: { index } })));
  assert.ok(best && "index" in best && [1, 2, 4].includes(best.index), JSON.stringify(best));
});
