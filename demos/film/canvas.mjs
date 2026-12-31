import { GlobalFonts, createCanvas, loadImage, Path2D } from "@napi-rs/canvas";
import { readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

export { createCanvas, loadImage, Path2D };

export async function register(work) {
  const fonts = join(work, "fonts");
  for (const file of await readdir(fonts)) {
    if (!file.endsWith(".ttf")) continue;
    const name = file.slice(0, -4);
    if (!GlobalFonts.register(await readFile(join(fonts, file)), name)) throw new Error("Missing " + name);
  }
}

export function paint(width, height, scale = 1) {
  const canvas = createCanvas(Math.ceil(width * scale), Math.ceil(height * scale));
  const pen = canvas.getContext("2d");
  pen.scale(scale, scale);
  pen.textBaseline = "alphabetic";
  pen.lineCap = "round";
  pen.lineJoin = "round";
  function box(x, y, w, h, r, color, stroke, weight = 1) {
    pen.beginPath();
    pen.roundRect(x, y, w, h, r);
    if (color) {
      pen.fillStyle = color;
      pen.fill();
    }
    if (stroke) {
      pen.lineWidth = weight;
      pen.strokeStyle = stroke;
      pen.stroke();
    }
  }
  function line(x, y, x1, y1, color, weight = 1) {
    pen.beginPath();
    pen.moveTo(x, y);
    pen.lineTo(x1, y1);
    pen.lineWidth = weight;
    pen.strokeStyle = color;
    pen.stroke();
  }
  function label(value, x, y, px, face = 500, color = "#f4f3f5", align = "left", tracking = 0) {
    pen.font = px + 'px "' + (typeof face === "number" ? "inter-" + face + "-normal" : face) + '"';
    pen.textAlign = align;
    pen.letterSpacing = tracking + "px";
    pen.fillStyle = color;
    if (color) pen.fillText(value, x, y);
    return pen.measureText(value).width;
  }
  function gradient(coords, colors) {
    const g = coords.length === 6 ? pen.createRadialGradient(...coords) : pen.createLinearGradient(...coords);
    for (const [pos, color] of colors) g.addColorStop(pos, color);
    return g;
  }
  return { canvas, pen, box, line, label, gradient, save: async (path) => writeFile(path, await canvas.encode("png")) };
}
