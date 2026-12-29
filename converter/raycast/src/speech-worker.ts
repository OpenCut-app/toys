import { availableParallelism } from "node:os";
import { join } from "node:path";
import { writeFile } from "node:fs/promises";
import { TranscribeModel } from "transcribe-cpp";

// Run native inference in its own process. Cancellation can then stop an
// in-flight native call, and a driver failure cannot take down Raycast.
async function transcribe(modelPath: string, target: string) {
  const library =
    process.platform === "win32"
      ? "transcribe.dll"
      : process.platform === "darwin"
        ? "libtranscribe.dylib"
        : "libtranscribe.so";
  process.env.TRANSCRIBE_LIBRARY = join(__dirname, "..", process.platform + "-" + process.arch, library);
  const model = await TranscribeModel.load(modelPath, {
    backend: process.platform === "darwin" && process.arch === "arm64" ? "auto" : "cpu",
  });
  try {
    const session = model.createSession({ nThreads: Math.min(8, availableParallelism()) });
    try {
      const stream = await session.stream({ commitPolicy: "stable_prefix" });
      try {
        const block = 16000 * 4 * 2;
        let pending = Buffer.alloc(0);
        let samples = 0;
        async function feed(data: Buffer) {
          const pcm = new Float32Array(data.length / 4);
          new Uint8Array(pcm.buffer).set(data);
          await stream.feed(pcm);
          samples += pcm.length;
          process.stdout.write(String(samples) + "\n");
        }
        for await (const chunk of process.stdin) {
          pending = Buffer.concat([pending, chunk]);
          while (pending.length >= block) {
            await feed(pending.subarray(0, block));
            pending = pending.subarray(block);
          }
        }
        if (pending.length % 4) throw new Error("Audio decoding stopped early.");
        if (pending.length) await feed(pending);
        await stream.finalize();
        const text = stream.text.full.trim();
        if (!text) throw new Error("No speech detected in this recording.");
        await writeFile(target, text + "\n", { flag: "wx" });
      } finally {
        stream.reset();
      }
    } finally {
      session.dispose();
    }
  } finally {
    model.dispose();
  }
}

void transcribe(process.argv[2], process.argv[3]).catch((error: Error) => {
  console.error(error.message);
  process.exitCode = 1;
});
