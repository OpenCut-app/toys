// High density, dark Raycast surfaces. The lit glass, rack focus, key travel,
// dropdown height and camera moves are all in Blender, independent of the UI.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Path2D, loadImage, paint, register } from "../../demos/film/canvas.mjs";

const work = resolve(process.argv[2]);
const dir = join(work, "plates");
await mkdir(dir, { recursive: true });
await register(work);
const { image, video } = JSON.parse(await readFile(join(work, "results.json")));
const raycast = JSON.parse(await readFile(new URL("../raycast/package.json", import.meta.url), "utf8"));
const commandTitle = raycast.commands.find(({ name }) => name === "convert-files").title;
const app = await loadImage(fileURLToPath(new URL(`../raycast/assets/${raycast.icon}`, import.meta.url)));
const still = await loadImage(join(work, image.file));
const movie = await loadImage(join(work, "sunrise", "0018.png"));
const white = "#faf9fc", dim = "#b4b1b8", blue = "#83bfff", grey = "#d5d4db";
const W = 754, H = 610;
const scale = Number(process.env.PLATE_SCALE || 5);
const carets = {};
let p, c, box, line, label, gradient;

function begin(w = W, h = H) {
  p = paint(w, h, scale);
  ({ pen: c, box, line, label, gradient } = p);
}
async function finish(name) {
  await p.save(join(dir, name + ".png"));
}

const paths = {
  search: "M16.8 16.8L21.5 21.5M18.5 10.7A7.8 7.8 0 1 1 2.9 10.7A7.8 7.8 0 1 1 18.5 10.7Z",
  back: "M11 5L4 12L11 19M4 12H21",
  enter: "M21 5V13Q21 15 19 15H3M8 10L3 15L8 20",
  chevron: "M5 9L12 16L19 9",
  up: "M5 15L12 8L19 15",
  photo: "M5 3.5H19Q22 3.5 22 6.5V17.5Q22 20.5 19 20.5H5Q2 20.5 2 17.5V6.5Q2 3.5 5 3.5ZM2.5 16L7 11Q8.5 9.5 10 11L17 20M14 15L16 13Q17 12 18 13L22 17M18 8A1.5 1.5 0 1 0 15 8A1.5 1.5 0 1 0 18 8",
  film: "M5 3H19Q22 3 22 6V18Q22 21 19 21H5Q2 21 2 18V6Q2 3 5 3ZM6.5 3V21M17.5 3V21M6.5 12H17.5M2 8H6.5M2 16H6.5M17.5 8H22M17.5 16H22",
  file: "M14 2H6Q4 2 4 4V20Q4 22 6 22H18Q20 22 20 20V8ZM14 2V7Q14 8 15 8H20M8 12H16M8 16H14",
  copy: "M14 8H5Q3 8 3 10V19Q3 21 5 21H14Q16 21 16 19V10Q16 8 14 8ZM8 5V4Q8 2 10 2H19Q21 2 21 4V14Q21 16 19 16H18.5",
  save: "M13 2H6Q4 2 4 4V20Q4 22 6 22H18Q20 22 20 20V9ZM13 2V8Q13 9 14 9H20M8 14L12 18L16 14M12 18V10",
  clip: "M8 4H5Q3 4 3 6V20Q3 22 5 22H19Q21 22 21 20V6Q21 4 19 4H16M9 2H15Q16 2 16 3V6H8V3Q8 2 9 2ZM8 11H16M8 15H14",
  clock: "M22 12A10 10 0 1 1 2 12A10 10 0 1 1 22 12M12 6V12L16 15",
  folder: "M2 6Q2 4 4 4H9L12 7H20Q22 7 22 9V18Q22 20 20 20H4Q2 20 2 18ZM2 9H22",
  calc: "M6 2H18Q20 2 20 4V20Q20 22 18 22H6Q4 22 4 20V4Q4 2 6 2ZM8 6H16M8 11H8.2M12 11H12.2M16 11H16.2M8 15H8.2M12 15H12.2M16 15V18M8 18H12",
  check: "M4 12L9 17L20 6",
  arrows: "M3 8H21M16 3L21 8L16 13M21 16H3M8 11L3 16L8 21",
  x: "M5 5L19 19M19 5L5 19",
  plus: "M12 3V21M3 12H21",
  smile: "M22 12A10 10 0 1 1 2 12A10 10 0 1 1 22 12M8 9H8.1M16 9H16.1M7.5 14Q12 20 16.5 14",
  layers: "M2 8L12 3L22 8L12 13ZM2 12L12 17L22 12M2 16L12 21L22 16",
  slider: "M3 6H9M13 6H21M3 12H15M19 12H21M3 18H6M10 18H21M9 4V8M15 10V14M6 16V20",
};
function icon(kind, x, y, size, color = grey, weight = 1.7) {
  c.save();
  c.translate(x-size/2, y-size/2);
  c.scale(size/24, size/24);
  c.strokeStyle = color;
  c.lineWidth = weight;
  c.stroke(new Path2D(paths[kind]));
  c.restore();
}
function key(text, x, y, width = 24, lit = false) {
  box(x, y-11, width, 22, 5, lit ? "#f8f6f4" : "#ffffff18", "#ffffff1c", .64);
  if (text === "enter") icon("enter", x+width/2, y, 15, lit ? "#242326" : "#e6e4ea", 2);
  else label(text, x+width/2, y+4.4, 12.2, 500, lit ? "#211f20" : grey, "center");
}
function plate() {
  begin();
  c.fillStyle = gradient([0, 0, W, H], [[0,"#26262c"], [.4,"#1a1a1f"], [.77,"#1e1e24"], [1,"#29252b"]]);
  c.fillRect(0, 0, W, H);
  c.fillStyle = gradient([-25, 50, 0, -25, 50, 415], [[0, "#65444a62"], [1, "#37263600"]]);
  c.fillRect(0, 0, W, H);
  line(0, 69, W, 69, "#ffffff23", .85);
  line(0, H-50, W, H-50, "#ffffff1f", .85);
  box(0, H-49.5, W, 50, 0, "#ffffff06");
}
function footer(action, pressed = false) {
  const y = H-25;
  c.drawImage(app, 18, y-10, 20, 20);
  label("OpenCut", 48, y+5, 14, 500, dim);
  label(action, W-207, y+5, 14.5, 600, white, "right", -.15);
  key("enter", W-197, y, 24, pressed);
  line(W-157, y-9, W-157, y+9, "#ffffff29", .9);
  label("Actions", W-142, y+5, 14, 500, grey);
  key("Ctrl", W-81, y, 35);
  key("K", W-42, y);
}
function top(title) {
  box(17, 19, 32, 32, 8, "#ffffff14", "#ffffff0e");
  icon("back", 33, 35, 18, grey, 2.1);
  label(title, 66, 41, 18, 600, white, "left", -.28);
}
function thumb(img, x, y, w, h, r) {
  c.save();
  box(x, y, w, h, r);
  c.clip();
  const a = img.width / img.height;
  const tw = Math.max(w, h*a), th = tw/a;
  c.drawImage(img, x-(tw-w)/2, y-(th-h)/2, tw, th);
  c.restore();
  box(x, y, w, h, r, null, "#ffffff2b", .7);
}
function format(name, x, y, size = 17) {
  let [type, tint] = ["photo", blue];
  if (["MP4","M4V","MOV","WebM","AVI","MKV"].includes(name)) [type, tint] = ["film","#b7a4ff"];
  if (["Text","PDF"].includes(name)) type = "file";
  icon(type, x, y, size, tint, 1.85);
  label(name, x+21, y+5.4, 15.8, 500, white, "left", -.18);
}

async function launch(letters) {
  plate();
  icon("search", 34.5, 34.5, 26, "#d7d4da", 1.95);
  const query = "convert".slice(0, letters);
  const width = label(query || "Search for apps and commands…", 63, 42, 23, 500, query ? white : "#a09fa9", "left", -.45);
  carets["q"+letters] = [query ? 65+width : 61, 34, 24];
  const home = [
    ["Clipboard History", "clip", "#69e4d7"], ["Search Files", "folder", "#79beff"],
    ["Search Emoji & Symbols", "smile", "#ffd780"], ["Calculator", "calc", "#ffc592"],
    [commandTitle, "app"], ["Extensions", "layers", "#eb95ba"], ["Settings", "slider", "#c5c6e4"],
  ];
  const matches = [
    [commandTitle, "app", "", raycast.title], ["Currency Converter", "arrows", "#82e6b5"],
    ["Time Zone Converter", "clock", "#9aaeff"], ["Color Converter", "layers", "#f796ac"],
  ];
  label(letters ? "Commands" : "Suggestions", 24, 97, 13.2, 600, "#b0aeb8", "left", -.06);
  const commands = !letters ? home : letters < 3 ? matches.concat([home[0], home[3]]) : matches;
  commands.forEach(([title, kind, color, subtitle], i) => {
    const y = 133 + i*54;
    if (i === 0) box(10, y-25, W-20, 50, 11, "#ffffff1b", "#ffffff0f", .76);
    if (kind === "app") c.drawImage(app, 24, y-15, 30, 30);
    else icon(kind, 39, y, 24.5, color, 1.8);
    const width = label(title, 69, y+6, 18, i === 0 ? 600 : 500, white, "left", -.25);
    if (subtitle) label(subtitle, 82+width, y+5.8, 15.2, 400, "#bbb9c2", "left", -.18);
    label("Command", W-27, y+5, 14.5, 400, dim, "right");
  });
  footer("Open Command");
  await finish("q"+letters);
}

async function form(item, selected, name, open = false, pressed = false) {
  plate();
  top(commandTitle);
  const x = 209, w = 363;
  const a = item ? 114 : 120;
  label("Files", x-23, a+5, 15.5, 500, grey, "right");
  box(x, a-18, w, 36, 7.5, "#ffffff14", "#ffffff17", .8);
  icon("plus", x+139, a, 17, white, 2);
  label("Add File", x+155, a+5.3, 15.6, 500, white);
  if (item) {
    const y = a+48;
    box(x, y-21, w, 42, 8, "#11111660", "#ffffff21", .9);
    thumb(item === image ? still : movie, x+10, y-12, 39, 24, 4);
    label(item.file, x+61, y+5.6, 16, 500, white, "left", -.22);
    icon("x", x+w-19, y, 13.4, dim, 2.1);
    label("Convert to", x-23, 243, 15.4, 500, grey, "right", -.18);
    box(x, 218, w, 39, 8, "#ffffff0a", open ? "#a4a1ad" : "#83818b", 1.24);
    format(selected, x+20, 237.5, 18);
    icon(open ? "up" : "chevron", x+w-20, 237.5, 15, grey, 1.95);
  } else {
    label("Tip", x-23, 191, 15.5, 500, grey, "right");
    label("Paste an image or video", x, 191, 16, 400, dim);
  }
  footer(item ? "Convert to " + selected : "Choose Files", pressed);
  await finish(name);
}

async function dropdown(item, highlight, filter = "") {
  const choices = filter ? ["Text"] : item.formats.slice(0, item === video ? 3 : 4);
  begin(363, 56 + 41 * choices.length);
  box(0, 0, 363, 240, 0, gradient([0, 0, 360, 185], [[0,"#34333a"], [1,"#28272c"]]));
  icon("search", 21, 22, 16, grey, 2);
  label(filter || "Search formats…", 39, 27, 14.6, 400, filter ? white : "#b2afb9", "left", -.12);
  line(0, 43, 363, 43, "#ffffff23", .85);
  choices.forEach((value,i) => {
    const y = 70+i*41;
    if (value === highlight) box(7, y-19.5, 349, 39, 6, "#ffffff20", "#ffffff0a", .65);
    format(value, 25, y, 17.7);
    if (value === item.formats[0]) icon("check", 338, y, 16, grey, 2.25);
  });
  await finish(filter ? "filter-"+filter : "pick-"+highlight);
}

async function result(item, edit = false) {
  plate();
  top("Text · " + item.file);
  label("Text", 186, 128, 15.5, 500, grey, "right");
  box(209, 98, 363, 176, 8, "#15141991", "#83818c", 1.18);
  const name = item === image ? "ocr" : edit ? "edited" : "transcript";
  const length = label(item.text + (edit ? "." : ""), 224, 129, 16.25, 400, white, "left", -.22);
  carets[name] = [225+length, 123, 19];
  label("Save to", 186, 331, 15.5, 500, grey, "right");
  box(209, 306, 363, 39, 8, "#ffffff08", "#ffffff20", .9);
  icon("folder", 230, 325, 20, blue);
  label("Downloads", 253, 331, 16, 500);
  footer("Copy Text");
  await finish(name);
}
async function actions(index, pressed = false) {
  begin(345, 189);
  box(0, 0, 345, 189, 0, gradient([0, 0, 345, 190], [[0,"#38363e"], [1,"#25252b"]]));
  const rows = [["copy","Copy Text","C"], ["save","Save as Text File","S"], ["clip","Paste Text in Active App"]];
  label("Actions", 16, 26, 13.2, 600, dim);
  rows.forEach(([kind, title, shortcut], i) => {
    const y = 56+i*41;
    if (i === index) box(7, y-19, 331, 38, 6.5, "#ffffff21", "#ffffff09", .7);
    icon(kind, 26, y, 17.7, white, 1.75);
    label(title, 47, y+5.3, 15.5, 500, white, "left", -.23);
    if (shortcut) {
      key("Ctrl", 266, y, 35, pressed && index === i);
      key(shortcut, 305, y, 24, pressed && index === i);
    }
  });
  line(0, 158, 345, 158, "#ffffff1f", .8);
  icon("search", 22, 174, 13, dim, 2);
  label("Search for actions…", 37, 178, 12.6, 400, dim);
  await finish((index ? "save" : "copy") + (pressed ? "-pressed" : ""));
}

for (let i=0; i<=7; i++) await launch(i);
await form(null, null, "empty");
await form(image, image.formats[0], "picture");
await form(image, image.formats[0], "picture-open", true);
await form(image, "Text", "picture-text");
await form(image, "Text", "picture-go", false, true);
await form(video, video.formats[0], "video");
await form(video, video.formats[0], "video-open", true);
await form(video, "Text", "video-text");
await form(video, "GIF", "video-gif");
await form(video, "GIF", "video-go", false, true);
await dropdown(image, "WebP");
await dropdown(image, "Text");
await dropdown(video, "MP4");
await dropdown(video, "GIF");
for (const filter of ["t","te","tex","text"]) await dropdown(video, "Text", filter);
await result(image);
await result(video);
await result(video, true);
await actions(0);
await actions(1);
await actions(0, true);
await actions(1, true);
await writeFile(join(dir, "carets.json"), JSON.stringify(carets));
