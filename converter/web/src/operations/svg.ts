// An SVG picture as PNG pixels, drawn by the browser at the picture's own
// size, which the Raycast extension's resvg would use: its width and height,
// else its viewBox, else 100 by 100. An SVG shown as an image loads nothing
// from elsewhere, so a picture that links to the web stays offline too.
import { checkSize } from "./png.ts";
import type { PageSize } from "./types.ts";

const units: Record<string, number> = {
  "": 1,
  px: 1,
  pt: 4 / 3,
  pc: 16,
  in: 96,
  cm: 96 / 2.54,
  mm: 96 / 25.4,
  em: 16,
  ex: 8,
};

function length(value: string | null) {
  const match = /^\s*([\d.]+(?:e[+-]?\d+)?)\s*([a-z]*)\s*$/i.exec(value ?? "");
  const unit = match && units[match[2].toLowerCase()];
  return unit ? Number(match[1]) * unit : undefined;
}

async function source(svg: Blob) {
  if (svg.size > 256_000_000) throw new Error("This image or document exceeds the 256 MB input limit.");
  const head = new Uint8Array(await svg.slice(0, 2).arrayBuffer());
  if (head[0] !== 31 || head[1] !== 139) return svg.text();
  // SVGZ, compressed with gzip.
  const text = await new Response(svg.stream().pipeThrough(new DecompressionStream("gzip"))).blob();
  if (text.size > 64000000) throw new Error("This SVG is too large.");
  return text.text();
}

export async function renderSvg(svg: Blob, signal: AbortSignal): Promise<{ png: Blob } & PageSize> {
  const parsed = new DOMParser().parseFromString(await source(svg), "image/svg+xml");
  const root = parsed.documentElement;
  if (root.localName !== "svg" || parsed.querySelector("parsererror")) throw new Error("This SVG could not be read.");
  const box = (root.getAttribute("viewBox") ?? "")
    .split(/[\s,]+/)
    .filter(Boolean)
    .map(Number);
  const [boxWidth, boxHeight] = box.length === 4 && box[2] > 0 && box[3] > 0 ? box.slice(2) : [undefined, undefined];
  let width = length(root.getAttribute("width"));
  let height = length(root.getAttribute("height"));
  if (boxWidth && boxHeight) {
    width ??= height ? (height * boxWidth) / boxHeight : boxWidth;
    height ??= (width * boxHeight) / boxWidth;
  }
  const size = { width: Math.ceil(width ?? 100), height: Math.ceil(height ?? 100) };
  checkSize(size);
  // Draw at exactly that size, whatever the browser takes as the default.
  root.setAttribute("width", String(size.width));
  root.setAttribute("height", String(size.height));
  const url = URL.createObjectURL(new Blob([new XMLSerializer().serializeToString(parsed)], { type: "image/svg+xml" }));
  try {
    const image = new Image(size.width, size.height);
    image.src = url;
    await image.decode().catch(() => {
      throw new Error("This SVG could not be read.");
    });
    signal.throwIfAborted();
    const canvas = Object.assign(document.createElement("canvas"), size);
    const context = canvas.getContext("2d");
    if (!context) throw new Error("This browser cannot draw this picture.");
    context.drawImage(image, 0, 0, size.width, size.height);
    const png = await new Promise<Blob | null>((done) => canvas.toBlob(done, "image/png"));
    // Browsers refuse canvases past their own size limit with no image at all.
    if (!png) throw new Error("This picture is too large for this browser.");
    return { png, ...size };
  } finally {
    URL.revokeObjectURL(url);
  }
}
