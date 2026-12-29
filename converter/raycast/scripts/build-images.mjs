import { buildSync } from "esbuild";
import { copyFileSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// The larger codecs live outside the command bundle. They are started only
// for a conversion that needs them, in a cancellable Node worker.
const { metafile } = buildSync({
  metafile: true,
  entryPoints: { images: "src/image-worker.ts", documents: "src/document-worker.ts", models: "src/model-worker.ts" },
  outdir: "assets",
  outExtension: { ".js": ".cjs" },
  platform: "node",
  target: "node22",
  format: "cjs",
  bundle: true,
  minify: true,
  banner: { js: 'let moduleUrl = require("node:url").pathToFileURL(__filename).href;' },
  define: { "import.meta.url": "moduleUrl" },
});
for (const [source, name] of [
  ["@visioncortex/vtracer/pkg/vtracer_wasm_bg.wasm", "vtracer_wasm_bg.wasm"],
  ["@jsquash/webp/codec/dec/webp_dec.wasm", "webp_dec.wasm"],
  ["@resvg/resvg-wasm/index_bg.wasm", "resvg.wasm"],
  ["@hyzyla/pdfium/dist/pdfium.wasm", "pdfium.wasm"],
  ["tesseract.js-core/tesseract-core-simd-lstm.wasm", "ocr.wasm"],
  ["@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz", "eng.traineddata.gz"],
]) {
  copyFileSync(join("node_modules", source), join("assets", name));
}

// Keep the dependencies' notices alongside the distributed JS and WASM.
const dependencies = new Set([
  "@hyzyla/pdfium",
  "@tesseract.js-data/eng",
  "@visioncortex/vtracer",
  "@jsquash/webp",
  "yauzl",
  "pend",
]);
for (const name of Object.keys(metafile.inputs)) {
  const dependency = /node_modules\/((?:@[^/]+\/)?[^/]+)/.exec(name);
  if (dependency) dependencies.add(dependency[1]);
}
const notices = [];
for (const name of [...dependencies].sort()) {
  const folder = join("node_modules", name);
  const pkg = JSON.parse(readFileSync(join(folder, "package.json"), "utf8"));
  notices.push(
    name + " " + pkg.version + " (" + pkg.license + ")",
    "https://www.npmjs.com/package/" + name + "/v/" + pkg.version,
  );
  for (const entry of readdirSync(folder)) {
    if (/^(?:licen[cs]e|copying|third_party_notices|notice)(?:\.md|\.txt)?$/i.test(entry)) {
      notices.push(readFileSync(join(folder, entry), "utf8").trim());
    }
  }
}
writeFileSync(join("assets", "THIRD_PARTY_NOTICES.txt"), notices.join("\n\n") + "\n");
