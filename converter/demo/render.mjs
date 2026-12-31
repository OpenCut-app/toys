// npm ci in demos/film, build Raycast's assets, then run
// npm run converter -- <scratch-directory> [--launch] [--out=directory] [--from=render] [--resume]
// Requires Blender 5.1, ffmpeg + ffprobe, Node 24 and Python with the packages
// in demos/film/requirements.txt. --launch also needs the local sound recordings
// and Raycast's speech model. The default renders just the silent README loop.
import { spawnSync } from "node:child_process";
import { copyFile, mkdir, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { launch: { type: "boolean" }, resume: { type: "boolean" },
    from: { type: "string" }, out: { type: "string" } },
});
if (positionals.length !== 1) throw new Error("Specify a directory for the film's intermediate files.");
const work = resolve(positionals[0]);
await mkdir(work, { recursive: true });
const folder = fileURLToPath(new URL(".", import.meta.url));
const studio = resolve(folder, "../../demos/film");
const out = values.out ? resolve(values.out) : join(folder, "dist");
const cut = JSON.parse(await readFile(join(folder, "cut.json")));
const python = process.env.PYTHON || (process.platform === "win32" ? "python.exe" : "python3");
const blender = process.env.BLENDER || (process.platform === "win32"
  ? join(process.env.ProgramFiles, "Blender Foundation", "Blender 5.1", "blender.exe") : "blender");

function run(bin, ...args) {
  const cmd = spawnSync(bin, args, { stdio: "inherit", windowsHide: true,
    env: { ...process.env, PYTHONUTF8: "1" } });
  if (cmd.error) throw cmd.error;
  if (cmd.status !== 0) throw new Error(bin + " exited with status " + cmd.status);
}
function shoot(file, out, width, samples, length) {
  run(blender, "--background", "--factory-startup", "--python-exit-code", "1",
      "--python", join(folder, file), "--", work, "--size", String(width), "--out", out,
      "--samples", String(samples), "--frames", "0:" + length, ...(values.resume ? ["--skip"] : []));
}

const stages = {
  source() {
    run(python, join(studio, "fonts.py"), work);
    shoot("sun.py", "sunrise", 1536, 24, 96);
  },
  examples() {
    run(process.execPath, "--experimental-strip-types", join(folder, "prepare.mjs"), work,
        ...(values.launch ? [] : ["--silent"]));
    run(process.execPath, join(folder, "screens.mjs"), work);
  },
  render() {
    shoot("film.py", "master", 1920, 128, cut.frames);
  },
  mix() {
    if (values.launch) run(python, join(folder, "mix.py"), work);
  },
  encode() {
    run(python, join(studio, "encode.py"), work, join(folder, "cut.json"), ...(values.launch ? ["--launch"] : []));
  },
  async check() {
    run(python, join(studio, "check.py"), work, join(folder, "cut.json"), ...(values.launch ? ["--launch"] : []));
    await copyFile(join(work, "demo.webp"), resolve(folder, "../demo.webp"));
    if (values.launch) {
      await mkdir(out, { recursive: true });
      for (const ext of ["mp4", "srt", "png"]) {
        const name = "OpenCut-for-Raycast." + ext;
        if (work !== out) await copyFile(join(work, name), join(out, name));
      }
    }
  },
};
if (values.from && !Object.hasOwn(stages, values.from)) throw new Error("Expected one of " + Object.keys(stages).join(", "));
for (const name of Object.keys(stages).slice(Object.keys(stages).indexOf(values.from || "source"))) {
  console.log("OpenCut · " + name);
  await stages[name]();
}
