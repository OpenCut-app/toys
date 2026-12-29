import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { defineConfig, type Plugin } from "vite";

const core = fileURLToPath(new URL("../../../core/", import.meta.url));
const raycast = fileURLToPath(new URL("../raycast/src/", import.meta.url));
const wasm = fileURLToPath(new URL("./public/convert.wasm", import.meta.url));

// The page cannot plan anything without the conversion engine.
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
  // Relative URLs, so dist/ works from any host and path.
  base: "./",
  plugins: [engine],
  resolve: {
    // Core's sources and the Raycast extension's shared converters import these
    // from folders without their own node_modules in CI: use this package's copies.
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
  // Mediabunny is most of the page, and loads in one piece.
  build: { target: "es2022", chunkSizeWarningLimit: 1500 },
});
