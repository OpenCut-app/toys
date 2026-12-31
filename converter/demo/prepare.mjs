// Render a designed screenshot, then pass it and our Blender footage to the
// very same Blood plans, workers and encoders as the Raycast extension.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFile, mkdir, mkdtemp, readFile, rmdir, unlink, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { paint, register } from "../../demos/film/canvas.mjs";
import { convert, extractText } from "../raycast/src/encode.ts";
import { formatTitle } from "../raycast/src/formats.ts";
import { createEngine } from "../raycast/src/plan.ts";
import { findTools, inspect, localTools } from "../raycast/src/probe.ts";
import { destinationsFor, makeJob, selectionFor } from "../raycast/src/targets.ts";

const work = resolve(process.argv[2]);
const assets = fileURLToPath(new URL("../raycast/assets", import.meta.url));
const voice = fileURLToPath(new URL("./sound/voice.wav", import.meta.url));
const silent = process.argv.includes("--silent");
const excerpt = JSON.parse(await readFile(new URL("./excerpt.json", import.meta.url), "utf8"));
const cache = process.env.RAYCAST_CACHE || (process.platform === "win32"
  ? join(process.env.LOCALAPPDATA, "Raycast", "extensions", "opencut")
  : join(homedir(), ".cache", "opencut-raycast"));
const wasm = await WebAssembly.compile(await readFile(join(assets, "convert.wasm")));
const menu = createEngine(wasm);
const signal = new AbortController().signal;
const ffmpeg = (...args) => execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-nostdin", ...args], { windowsHide: true });
globalThis.fetch = async () => { throw new Error("Run a transcription in Raycast first to cache the speech model."); };

async function screenshot() {
  const path = join(work, "Screenshot.png");
  const { pen, label, gradient, save } = paint(1200, 488);
  pen.fillStyle = gradient([930, 650, 6, 930, 650, 865], [[0, "#ff2a18"], [.39, "#760817"], [.63, "#290812"], [1, "#0b090f"]]);
  pen.fillRect(0, 0, 1200, 488);
  for (let i = 0; i < 13; i++) {
    pen.strokeStyle = "rgba(255,136,100," + (.68 - i*.047) + ")";
    pen.lineWidth = i === 0 ? 2 : 1;
    pen.beginPath();
    pen.arc(935, 862, 517 + i*(i+3)*.65, 0, Math.PI*2);
    pen.stroke();
  }
  const msg = "Meet me before sunrise.";
  label(msg, 600, 262, 98, "instrument-serif-400-normal", "#fff4e8", "center", -.6);
  await save(path);
  return path;
}

async function example(path, tools, targets) {
  const source = await inspect(tools, path, signal);
  const engine = createEngine(wasm, tools.offer);
  const selection = selectionFor([path], menu);
  const data = { file: basename(path), formats: destinationsFor(selection).slice(0, 8).map(formatTitle) };
  for (const id of targets) {
    const job = makeJob(selection, {}, id);
    assert.ok(job, "Unavailable target " + id);
    const options = { ...job.options, location: "source" };
    if (id === "txt") {
      const result = await extractText(tools, engine.plan, source, options, signal);
      data.text = result.text;
      data.title = formatTitle({ format: job.options.format });
    } else {
      // The scratch disk can be exFAT. Publish on the local filesystem,
      // then carry the exact output back to the film's working directory.
      const folder = await mkdtemp(join(tmpdir(), "opencut-film-"));
      const result = await convert(tools, engine.plan, source, { ...options, location: "custom", folder }, signal);
      data.loop = basename(result.path);
      const saved = join(work, data.loop);
      await copyFile(result.path, saved);
      await unlink(result.path);
      await rmdir(folder);
      const dir = join(work, "loop");
      await mkdir(dir, { recursive: true });
      ffmpeg("-i", saved, "-vf", "fps=24", "-start_number", "0", join(dir, "%04d.png"));
    }
  }
  console.log(data);
  return data;
}

await register(work);
const image = await example(await screenshot(), localTools(assets, cache), ["txt"]);
assert.equal(image.text, "Meet me before sunrise.");
if (!process.argv.includes("--image")) {
  const movie = await mkdtemp(join(work, "example-"));
  const path = join(movie, "First Light.mov");
  const sound = silent ? ["-an"] : ["-ss", "19.55", "-t", "4", "-i", voice,
    "-af", "afade=in:d=0.1,afade=out:st=3.55:d=0.4", "-c:a", "pcm_s16le"];
  ffmpeg("-framerate", "24", "-i", join(work, "sunrise", "%04d.png"), ...sound,
    "-c:v", "libx264", "-crf", "12", "-pix_fmt", "yuv420p", "-t", "4", path);
  const video = await example(path, await findTools(undefined, assets, cache), silent ? ["gif"] : ["txt", "gif"]);
  if (silent) video.text = excerpt.text;
  else assert.equal(video.text, excerpt.text);
  assert.equal(video.loop, "First Light.gif");
  await writeFile(join(work, "results.json"), JSON.stringify({ image, video }, null, 2));
}
