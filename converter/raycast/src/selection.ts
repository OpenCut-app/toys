import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";

const execute = promisify(execFile);

interface Application {
  path: string;
  name: string;
  windowsAppId?: string;
}

export function isExplorerContext(app: Application) {
  // Raycast may have taken focus by the time the command loads. A known
  // unrelated foreground app must never inherit a background selection.
  return [app.path, app.windowsAppId, app.name].some(
    (value) =>
      value && /(?:^|[\\/!])(?:explorer|raycast|file explorer|microsoft\.windows\.explorer)(?:\.exe)?$/i.test(value),
  );
}

export async function selectedFiles(
  raycast: () => Promise<{ path: string }[]>,
  explorer?: () => Promise<string[]>,
  frontmost?: () => Promise<Application>,
): Promise<string[]> {
  // Raycast can reject or return an empty list when the launcher takes focus.
  const items = await raycast().catch(() => []);
  if (items.length) return items.map((item) => item.path);
  if (!explorer) return [];
  const app = await frontmost?.().catch(() => undefined);
  if (app && !isExplorerContext(app)) return [];
  return explorer().catch(() => []);
}

export async function explorerSelection(assets: string, signal: AbortSignal): Promise<string[]> {
  const options = { signal, windowsHide: true, timeout: 3000, encoding: "utf8" as const };
  const helper = join(assets, "explorer-selection.exe");
  const { stdout } = await execute(helper, [], options).catch(async (error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
    // Bundles built outside Windows ship the same source without a Windows executable.
    const shell = join(
      process.env.SystemRoot ?? "C:\\Windows",
      "System32",
      "WindowsPowerShell",
      "v1.0",
      "powershell.exe",
    );
    const source = await readFile(join(assets, "explorer-selection.cs"), "utf8");
    const script = `$ErrorActionPreference = 'Stop'\nAdd-Type -TypeDefinition @'\n${source}\n'@\n[Explorer]::Main()`;
    return execute(shell, ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", script], options);
  });
  return stdout.split(/\r?\n/).filter(Boolean);
}

// These are known non-inputs. Keep unrecognized extensions probeable for
// media with unusual names.
export function eligibleFiles(paths: string[]) {
  const accepted: string[] = [],
    ignored: string[] = [];
  for (const path of paths) {
    if (/\.(?:xhtml|docx|txt|zip)$/i.test(path)) ignored.push(path);
    else accepted.push(path);
  }
  return { accepted, ignored };
}
