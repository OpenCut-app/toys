import { join } from "node:path";
import { Worker } from "node:worker_threads";

export type ImageReader = "webp" | "svg" | "pdf";
export type PdfPart = { type: "pdf" | "jpg"; path: string };
export type ImageTask =
  | { task: "read"; type: ImageReader; path: string; target?: string; page?: number }
  | { task: "write"; type: "svg"; path: string; target: string; size: Dimensions }
  | { task: "pdf"; parts: PdfPart[]; target: string };

export interface Dimensions {
  width: number;
  height: number;
}
export interface ImageInfo extends Dimensions {
  frames?: number;
  durationMs?: number;
  pages?: Dimensions[];
}

export async function imageTask(assets: string, task: ImageTask, signal?: AbortSignal) {
  return runWorker<ImageInfo>(assets, "images", task, signal);
}

export async function runWorker<T>(
  assets: string,
  workerName: "images" | "documents" | "models",
  task: unknown,
  signal?: AbortSignal,
  onProgress?: (fraction: number) => void,
) {
  signal?.throwIfAborted();
  const worker = new Worker(join(assets, workerName + ".cjs"), { workerData: task, execArgv: [] });
  try {
    return await new Promise<T>((resolve, reject) => {
      function cancel() {
        reject(signal?.reason);
      }
      signal?.addEventListener("abort", cancel, { once: true });
      worker.once("error", reject);
      worker.on("message", (value) => {
        if (typeof value?.progress === "number") onProgress?.(value.progress);
        else resolve(value);
      });
      worker.once("exit", () => {
        signal?.removeEventListener("abort", cancel);
        reject(new Error("The conversion worker stopped before it finished."));
      });
    });
  } finally {
    await worker.terminate();
  }
}
