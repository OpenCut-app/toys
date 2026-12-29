import { build } from "esbuild";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { access, cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = "assets/speech";
const lock = JSON.parse(await readFile("package-lock.json", "utf8")).packages;
const binding = lock["node_modules/transcribe-cpp"];
const platforms = [
  ["win32-x64", "cpu-vulkan"],
  ["darwin-arm64", "metal"],
  ["darwin-x64", "cpu"],
];
const host = process.platform + "-" + process.arch;
if (process.platform === "linux") platforms.push([host, "cpu-vulkan"]);

// npm installs native optional dependencies for the build host only.
// Include every supported Raycast target even when bundling on another OS.
async function withPackage(name, consume) {
  const local = "node_modules/" + name;
  const entry = lock[local];
  if (!entry?.integrity?.startsWith("sha512-")) throw new Error("Missing locked integrity for " + name);
  if (
    await readFile(join(local, "package.json"), "utf8").then(
      (data) => JSON.parse(data).version === entry.version,
      () => false,
    )
  ) {
    await consume(local);
    return;
  }
  const temp = await mkdtemp(join(tmpdir(), "opencut-binding-"));
  try {
    const response = await fetch(entry.resolved, { signal: AbortSignal.timeout(90000) });
    if (!response.ok) throw new Error("Cannot fetch " + name + " (" + response.status + ")");
    const data = Buffer.from(await response.arrayBuffer());
    if ("sha512-" + createHash("sha512").update(data).digest("base64") !== entry.integrity)
      throw new Error("Integrity mismatch for " + name);
    execFileSync("tar", ["-xzf", "-", "-C", temp], { input: data, windowsHide: true });
    await consume(join(temp, "package"));
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}

await mkdir(join(root, "dist"), { recursive: true });
await writeFile(join(root, "package.json"), JSON.stringify({ name: "transcribe-cpp", version: binding.version }));
await cp("node_modules/transcribe-cpp/LICENSE", join(root, "LICENSE"));
for (const file of ["LICENSE.txt", "src/koffi/index.cjs", "src/koffi/src/static.cjs"]) {
  await cp(join("node_modules/koffi", file), join(root, "koffi", file));
}
await Promise.all(
  platforms.map(async ([platform, lane]) => {
    const native = "@transcribe-cpp/" + platform + "-" + lane;
    const ffi = "@koromix/koffi-" + platform;
    const dir = join(root, platform);
    const marker = join(dir, "versions.json");
    const stamp = JSON.stringify([native, ffi].map((name) => lock["node_modules/" + name].integrity));
    const triplet = platform.replace("-", "_");
    const node = join(root, "koffi/build/koffi", triplet, "koffi.node");
    const main = platform.startsWith("win32")
      ? "transcribe.dll"
      : platform.startsWith("darwin")
        ? "libtranscribe.dylib"
        : "libtranscribe.so";
    if (
      (await readFile(marker, "utf8").catch(() => "")) === stamp &&
      (await Promise.all([access(node), access(join(dir, main))]).then(
        () => true,
        () => false,
      ))
    )
      return;
    await mkdir(dir, { recursive: true });
    await withPackage(native, async (folder) => {
      for (const name of await readdir(folder)) {
        // The Windows CPU backends select the available instruction set at runtime.
        if ((/\.(dll|dylib|so)$/.test(name) && name !== "ggml-vulkan.dll") || name === "licenses")
          await cp(join(folder, name), join(dir, name), { recursive: true });
      }
    });
    await withPackage(ffi, async (folder) => cp(join(folder, triplet, "koffi.node"), node));
    await access(join(dir, main));
    await writeFile(marker, stamp);
  }),
);

await build({
  entryPoints: ["src/speech-worker.ts"],
  outfile: join(root, "dist", "speech.cjs"),
  platform: "node",
  target: "node22",
  format: "cjs",
  bundle: true,
  minify: true,
  banner: { js: 'const bindingUrl = require("node:url").pathToFileURL(__filename).href;' },
  define: { "import.meta.url": "bindingUrl" },
  plugins: [
    {
      name: "native-koffi",
      setup(builder) {
        builder.onResolve({ filter: /^koffi$/ }, () => ({ path: "../koffi/src/koffi/index.cjs", external: true }));
      },
    },
  ],
});
