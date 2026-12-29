import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { Worker } from "node:worker_threads";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { Source } from "./formats.ts";
import { MissingTools, type Tools } from "./probe.ts";
import { ensureSpeechModel, type DownloadProgress } from "./downloads.ts";

// The packaged Windows host may run Node from WindowsApps, where starting a
// second copy is denied. Use the same entry point and streams in a thread
// when the host cannot spawn itself. Inference still runs off the UI thread.
async function startRecognizer(entry: string, model: string, target: string) {
  try {
    const child = spawn(process.execPath, [entry, model, target], {
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
    });
    await once(child, "spawn");
    return child;
  } catch (reason) {
    if (!["EPERM", "EACCES", "ENOENT"].includes((reason as NodeJS.ErrnoException).code ?? "")) throw reason;
    return new Worker(entry, { argv: [model, target], stdin: true, stdout: true, stderr: true, execArgv: [] });
  }
}

function finished(child: ChildProcess | Worker) {
  return new Promise<void>((resolve, reject) => {
    let detail = "";
    child.stderr!.setEncoding("utf8").on("data", (data: string) => {
      detail = (detail + data).slice(-2000);
    });
    child.once("error", reject);
    const done = (code: number | null) => {
      if (code === 0) resolve();
      else if (detail.includes("No speech detected")) reject(new Error("No speech detected in this recording."));
      else if (process.platform === "win32" && (code === 3221225477 || /dll|specified module/i.test(detail)))
        reject(new Error("Speech recognition couldn’t start. Update the Microsoft Visual C++ x64 runtime."));
      else reject(new Error("Speech recognition failed. " + detail.trim().split("\n").at(-1)?.slice(-200)));
    };
    if (child instanceof Worker) child.once("exit", done);
    else child.once("close", done);
  });
}

export async function transcript(
  tools: Tools,
  source: Source,
  target: string,
  signal: AbortSignal,
  report: DownloadProgress,
) {
  if (!source.sound) throw new Error("This file has no soundtrack to transcribe.");
  if (!(process.arch === "x64" || (process.arch === "arm64" && process.platform === "darwin")))
    throw new Error(
      "Transcription needs Intel or Apple silicon on Mac, or a 64-bit x86 Raycast installation on Windows.",
    );
  if (!tools.media) throw new MissingTools();
  const model = await ensureSpeechModel(tools.cache, signal, report);
  signal.throwIfAborted();
  report("Transcribing speech…");
  const recognizer = await startRecognizer(join(tools.assets, "speech", "dist", "speech.cjs"), model, target);
  const decoder = new AbortController();
  // The recognizer reads mono 16 kHz float samples.
  const sound = { stream: source.sound.index, sample_rate: 16000, channels: 1 };
  const decoded = Readable.from(tools.media.samples(source.path, sound, decoder.signal));

  const stop = () => {
    decoder.abort();
    if (recognizer instanceof Worker) void recognizer.terminate();
    else recognizer.kill();
  };
  signal.addEventListener("abort", stop, { once: true });
  if (signal.aborted) stop();
  let pending = "";
  recognizer.stdout.setEncoding("utf8").on("data", (chunk: string) => {
    const lines = (pending + chunk).split("\n");
    pending = lines.pop()!;
    const samples = Number(lines.at(-1));
    if (samples && source.durationMs)
      report("Transcribing speech · " + Math.min(99, Math.floor((samples * 100) / (16 * source.durationMs))) + "%");
  });
  const pipe = pipeline(decoded, recognizer.stdin!, { signal }).catch((reason) => {
    signal.throwIfAborted();
    throw new Error("Couldn’t decode the recording’s audio.", { cause: reason });
  });
  try {
    const results = await Promise.allSettled([finished(recognizer), pipe]);
    signal.throwIfAborted();
    for (const result of results) if (result.status === "rejected") throw result.reason;
  } finally {
    signal.removeEventListener("abort", stop);
    stop();
  }
}
