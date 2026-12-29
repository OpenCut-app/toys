/// <reference types="vite/client" />
// PDF assembly and vector tracing, in a worker the page terminates to cancel.
import tracerSource from "@visioncortex/vtracer/pkg/vtracer_wasm.js?raw";
import tracerWasm from "@visioncortex/vtracer/pkg/vtracer_wasm_bg.wasm?url";
import { assemble, type Part } from "./assemble.ts";
import { traceSvg, type Vectorize } from "./trace.ts";
import type { PageSize } from "./types.ts";
import { fetchBytes, respond } from "./worker.ts";

export type ImageTask = { task: "pdf"; parts: Part[] } | { task: "trace"; png: Blob; size: PageSize };

// vtracer ships only a Node build, which reads its WebAssembly with `fs`.
// Its bindings are otherwise plain JavaScript: run them with the fetched bytes.
async function vtracer(): Promise<Vectorize> {
  const wasm = await fetchBytes(tracerWasm);
  const exports: { vectorize_bytes?: Vectorize } = {};
  new Function("exports", "require", "__dirname", tracerSource)(exports, () => ({ readFileSync: () => wasm }), ".");
  return exports.vectorize_bytes!;
}

respond<ImageTask>(async (request) => {
  if (request.task === "pdf") return assemble(request.parts);
  const svg = traceSvg(await vtracer(), new Uint8Array(await request.png.arrayBuffer()), request.size);
  return new Blob([svg], { type: "image/svg+xml" });
});
