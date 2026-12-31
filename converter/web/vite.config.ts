import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { defineConfig, type Plugin } from "vite";

const core = fileURLToPath(new URL("../../../core/", import.meta.url));
const raycast = fileURLToPath(new URL("../raycast/src/", import.meta.url));
const wasm = fileURLToPath(new URL("./public/convert.wasm", import.meta.url));

const engine: Plugin = {
  name: "converter-engine",
  buildStart() {
    if (!existsSync(wasm))
      this.error(
        "public/convert.wasm is missing. Run `npm run engine` (needs the Blood SDK), " +
          "or copy ../raycast/assets/convert.wasm into public/.",
      );
  },
};

export default defineConfig({
  base: "./",
  plugins: [engine],
  resolve: {
    dedupe: [
      "mediabunny",
      "hast-util-from-html",
      "hast-util-to-mdast",
      "hast-util-to-text",
      "mdast-util-gfm",
      "mdast-util-to-markdown",
      "micromark",
      "micromark-extension-gfm",
      "three",
    ],
  },
  server: { fs: { allow: [".", core, raycast] } },
  build: { target: "es2022", chunkSizeWarningLimit: 1500 },
});
