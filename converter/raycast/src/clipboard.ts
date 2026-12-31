import { execFile } from "node:child_process";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { uniquePaths } from "./batch.ts";

type ReadClipboard = () => Promise<{ file?: string; text?: string }>;

function localPath(value: string) {
  const path = /^file:\/\//i.test(value) ? fileURLToPath(value) : value;
  if (!isAbsolute(path) || /^[\\/]{2}/.test(path) || path.includes("\0")) throw new Error("Paste a local file.");
  return path;
}

const windows = `
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName System.Windows.Forms,System.Drawing
$data = [System.Windows.Forms.Clipboard]::GetDataObject()
if (!$data) { return }
if ($data.GetDataPresent([System.Windows.Forms.DataFormats]::FileDrop)) {
  ConvertTo-Json -Compress -InputObject @($data.GetData([System.Windows.Forms.DataFormats]::FileDrop))
  return
}
if ($data.GetDataPresent('PNG')) {
  $png = $data.GetData('PNG')
  if ($png -is [IO.MemoryStream] -and $png.Length -gt 0) {
    try { [IO.File]::WriteAllBytes($env:OPENCUT_IMAGE, $png.ToArray()) }
    finally { $png.Dispose() }
    return
  }
}
if ($data.GetDataPresent([System.Windows.Forms.DataFormats]::Bitmap)) {
  $image = $data.GetData([System.Windows.Forms.DataFormats]::Bitmap)
  try { $image.Save($env:OPENCUT_IMAGE, [System.Drawing.Imaging.ImageFormat]::Png) }
  finally { $image.Dispose() }
}
`;

const macOS = `
ObjC.import("AppKit")
function run(argv) {
  const board = $.NSPasteboard.generalPasteboard
  if (board.types.containsObject("NSFilenamesPboardType")) {
    const files = ObjC.deepUnwrap(board.propertyListForType("NSFilenamesPboardType"))
    if (files && files.length) return JSON.stringify(files)
  }
  let png
  if (board.types.containsObject("public.png")) {
    png = board.dataForType("public.png")
  } else if (board.types.containsObject("public.tiff")) {
    const tiff = board.dataForType("public.tiff")
    png = $.NSBitmapImageRep.imageRepWithData(tiff).representationUsingTypeProperties($.NSPNGFileType, $({}))
  } else return
  if (!png.writeToFileAtomically(argv[0], true)) throw new Error("Cannot write the clipboard image.")
}
`;

const execute = promisify(execFile);

async function nativeFiles(image: string, signal: AbortSignal): Promise<string[]> {
  const options = { timeout: 5000, signal, windowsHide: true };
  let stdout: string;
  if (process.platform === "win32") {
    const shell = join(
      process.env.SystemRoot ?? "C:\\Windows",
      "System32",
      "WindowsPowerShell",
      "v1.0",
      "powershell.exe",
    );
    ({ stdout } = await execute(shell, ["-NoLogo", "-NoProfile", "-NonInteractive", "-STA", "-Command", windows], {
      ...options,
      env: { ...process.env, OPENCUT_IMAGE: image },
    }));
  } else if (process.platform === "darwin") {
    ({ stdout } = await execute("/usr/bin/osascript", ["-l", "JavaScript", "-e", macOS, image], options));
  } else return [];
  return stdout.trim() ? JSON.parse(stdout) : [];
}

function screenshotName(selected: string[]) {
  const taken = new Set(selected.map((path) => basename(path).toLowerCase()));
  let name = "Screenshot.png";
  for (let i = 2; taken.has(name.toLowerCase()); i++) name = `Screenshot (${i}).png`;
  return name;
}

export async function readPaste(read: ReadClipboard, signal: AbortSignal, selected: string[], native = nativeFiles) {
  signal.throwIfAborted();
  const folder = await mkdtemp(join(tmpdir(), "opencut-paste-"));
  const image = join(folder, screenshotName(selected));
  const dispose = () => rm(folder, { recursive: true, force: true, maxRetries: 3 });
  let keep = false;
  try {
    let paths: string[];
    try {
      paths = await native(image, signal);
      signal.throwIfAborted();
      if ((await stat(image).catch(() => undefined))?.size) {
        keep = true;
        return { paths: [image], dispose };
      }
    } catch {
      signal.throwIfAborted();
      paths = [];
    }
    if (!paths.length) {
      const { file, text = "" } = await read();
      signal.throwIfAborted();
      if (file) paths = [file];
      else return { paths: [], text };
    }
    return { paths: uniquePaths(paths.map(localPath)) };
  } finally {
    if (!keep) await dispose();
  }
}
