import { spawn } from "node:child_process";
import { join } from "node:path";
import { openPromise } from "yauzl";

// Both supported systems ship bsdtar. Its @archive source passes entries
// straight to the ZIP writer. No archive member becomes a local path.
export async function repackZip(source: string, target: string, signal: AbortSignal) {
  const executable =
    process.platform === "win32"
      ? join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe")
      : process.platform === "darwin"
        ? "/usr/bin/tar"
        : "bsdtar";
  signal.throwIfAborted();
  const child = spawn(executable, ["-c", "--format", "zip", "-f", target, "@" + source], {
    windowsHide: true,
    stdio: ["ignore", "ignore", "pipe"],
  });
  let detail = "";
  child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
    detail = (detail + chunk).slice(-4096);
  });
  const stop = () => child.kill();
  signal.addEventListener("abort", stop, { once: true });
  try {
    const code = await new Promise<number | null>((resolve, reject) => {
      child.once("error", () => reject(new Error("Cannot find the system archive tool (bsdtar).")));
      child.once("close", resolve);
    });
    signal.throwIfAborted();
    if (/passphrase|encrypt|password/i.test(detail))
      throw new Error("Unlock the protected archive before converting it.");
    if (code !== 0 || /removing leading|truncat|skipping/i.test(detail))
      throw new Error("Couldn’t read every entry. Check that the archive is complete and unencrypted.");
  } finally {
    signal.removeEventListener("abort", stop);
  }
  // Refuse to publish unsafe names, symlinks and conflicting entries.
  const archive = await openPromise(target, { autoClose: false, strictFileNames: true });
  const names = new Set<string>();
  try {
    for await (const entry of archive.eachEntry()) {
      signal.throwIfAborted();
      const type = (entry.externalFileAttributes >>> 16) & 0xf000;
      const parts = entry.fileName.split("/").filter((part) => part !== "" && part !== ".");
      if (
        (type && type !== 0x8000 && type !== 0x4000) ||
        entry.isEncrypted() ||
        parts.some((part) => part === ".." || /[:\\]|\p{Cc}/u.test(part))
      )
        throw new Error("The archive contains protected files, links or unsafe paths.");
      const key = parts.join("/");
      if (names.has(key)) throw new Error("The archive contains duplicate paths.");
      names.add(key);
    }
  } finally {
    archive.close();
  }
}
