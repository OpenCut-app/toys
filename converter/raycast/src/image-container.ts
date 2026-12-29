import { imageTask } from "./images.ts";
import type { Plan } from "./plan.ts";

// The media backend writes the pixels; these two formats are finished here.
// A traced SVG starts from a PNG, and a PDF is assembled from JPEG pages.
export function intermediate(extension: string) {
  switch (extension) {
    case "svg":
      return "png";
    case "pdf":
      return "jpg";
    default:
      return extension;
  }
}

export async function wrapImage(assets: string, path: string, extension: string, plan: Plan, signal: AbortSignal) {
  if (extension !== "svg") throw new Error("Unsupported image container.");
  const target = path + "." + extension;
  await imageTask(
    assets,
    { task: "write", type: extension, path, target, size: { width: plan.width, height: plan.height } },
    signal,
  );
  return target;
}
