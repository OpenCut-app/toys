// A headless Chromium-family browser and a static server for dist/, as core's
// browser test finds and serves them. OPENCUT_BROWSER names an executable to
// use instead of the search.
import { existsSync, readdirSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { homedir } from "node:os";
import { extname, join, normalize, sep } from "node:path";
import { chromium, type Browser } from "playwright-core";

/** Chromium builds Playwright has downloaded, newest first. */
function downloaded(): string[] {
  const cache =
    process.env.PLAYWRIGHT_BROWSERS_PATH ||
    (process.platform === "win32"
      ? join(process.env.LOCALAPPDATA ?? join(homedir(), "AppData", "Local"), "ms-playwright")
      : process.platform === "darwin"
        ? join(homedir(), "Library", "Caches", "ms-playwright")
        : join(homedir(), ".cache", "ms-playwright"));
  if (!existsSync(cache)) return [];
  const executables = [
    "chrome-win64/chrome.exe",
    "chrome-win/chrome.exe",
    "chrome-linux64/chrome",
    "chrome-linux/chrome",
    "chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing",
    "chrome-mac/Chromium.app/Contents/MacOS/Chromium",
  ];
  return readdirSync(cache)
    .filter((name) => /^chromium-\d+$/.test(name))
    .sort((a, b) => Number(b.split("-")[1]) - Number(a.split("-")[1]))
    .flatMap((name) => executables.map((path) => join(cache, name, path)))
    .filter((path) => existsSync(path));
}

export async function launch(): Promise<{ browser: Browser; name: string } | { reasons: string[] }> {
  const options: { name: string; executablePath?: string; channel?: string }[] = process.env.OPENCUT_BROWSER
    ? [{ name: process.env.OPENCUT_BROWSER, executablePath: process.env.OPENCUT_BROWSER }]
    : [
        { name: "Google Chrome", channel: "chrome" },
        ...[chromium.executablePath(), ...downloaded()]
          .filter((path, i, all) => existsSync(path) && all.indexOf(path) === i)
          .map((path) => ({ name: path, executablePath: path })),
      ];
  const reasons: string[] = [];
  for (const { name, ...option } of options) {
    try {
      return { browser: await chromium.launch({ ...option, headless: true }), name };
    } catch (error) {
      reasons.push(`${name}: ${(error instanceof Error ? error.message : String(error)).split("\n")[0]}`);
    }
  }
  return { reasons };
}

const types: Record<string, string> = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".css": "text/css",
  ".wasm": "application/wasm",
  ".svg": "image/svg+xml",
  ".json": "application/json",
};

/** Plain static files under a path, the way any host would serve dist/. */
export async function serve(root: string, prefix = "/"): Promise<{ server: Server; url: string }> {
  const server = createServer(async (request, response) => {
    const full = decodeURIComponent(new URL(request.url ?? "/", "http://localhost").pathname);
    if (!full.startsWith(prefix)) return void response.writeHead(404).end();
    const path = "/" + full.slice(prefix.length);
    const file = normalize(join(root, path.endsWith("/") ? path + "index.html" : path));
    if (!file.startsWith(normalize(root + sep))) return void response.writeHead(403).end();
    try {
      const body = await readFile(file);
      response.writeHead(200, { "content-type": types[extname(file)] ?? "application/octet-stream" });
      response.end(body);
    } catch {
      response.writeHead(404).end();
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  // localhost, not 127.0.0.1, so the page is a secure context.
  return { server, url: `http://localhost:${(server.address() as AddressInfo).port}${prefix}` };
}
