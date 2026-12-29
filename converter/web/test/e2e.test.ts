// Real conversions through the built page in a headless browser: pick a file,
// choose a format, convert, download, and check the downloaded bytes.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { after, before, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { unzipSync } from "fflate";
import type { Browser, Page } from "playwright-core";
import { launch, serve } from "./browser.ts";

const dist = fileURLToPath(new URL("../dist/", import.meta.url));
const fixture = (name: string) => fileURLToPath(new URL(`../../../../core/media/fixtures/${name}`, import.meta.url));

// Formats this backend never writes, whatever the browser: they must never be offered.
const never = ["avi", "mpeg", "flv", "asf", "wma", "vob", "ogv", "3gp", "m2ts", "tiff", "psd", "heic", "jxl"];

const ascii = (bytes: Uint8Array, start: number, length: number) => String.fromCharCode(...bytes.subarray(start, start + length));

let browser: Browser | undefined;
let skip = "";
let url = "";
let stop = () => {};

before(async () => {
  if (!existsSync(dist + "index.html")) throw new Error("dist/ is missing. Run npm run build first.");
  const launched = await launch();
  if (!("browser" in launched)) {
    skip = `no browser could be launched (set OPENCUT_BROWSER, or run npx playwright-core install chromium): ${launched.reasons.join("; ")}`;
    return;
  }
  browser = launched.browser;
  // Served below a path, as on any subdomain or folder: every URL must be relative.
  const served = await serve(dist, "/tools/converter/");
  url = served.url;
  stop = () => served.server.close();
  console.log(`# browser: ${launched.name}`);
});

after(async () => {
  stop();
  await browser?.close();
});

async function open() {
  const context = await browser!.newContext({ acceptDownloads: true });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(url);
  await page.waitForSelector("body[data-ready]", { timeout: 60_000 });
  assert.equal(await page.getAttribute("body", "data-ready"), "true", await page.textContent("#status") ?? "");
  return { page, errors };
}

type Input = { name: string; mimeType: string; buffer: Buffer };

/** Choose files and wait until they are read; the formats offered for them. */
async function pick(page: Page, ...files: string[] | Input[]) {
  await page.setInputFiles("#files", files.map((file) => (typeof file === "string" ? fixture(file) : file)) as string[] | Input[]);
  await page.waitForFunction(() => !document.querySelector("#file-list")?.textContent?.includes("Reading…"));
  const failed = await page.$$eval("#file-list .failed", (items) => items.map((item) => item.textContent));
  assert.deepEqual(failed, [], "every fixture is readable");
  return page.$$eval("input[data-format]", (inputs) => inputs.map((input) => (input as HTMLInputElement).value));
}

async function convert(page: Page, format: string, count = 1) {
  await page.check(`[data-format="${format}"]`);
  await page.click("#convert");
  await page.waitForFunction(
    (count) => document.querySelectorAll("#result-list li").length >= count && document.querySelector("#cancel")?.hasAttribute("hidden"),
    count,
    { timeout: 120_000 },
  );
  const failed = await page.$$eval("#result-list .failed", (items) => items.map((item) => item.textContent));
  assert.deepEqual(failed, [], (await page.textContent("#status")) ?? "");
}

async function download(page: Page, selector: string) {
  const [file] = await Promise.all([page.waitForEvent("download"), page.click(selector)]);
  return { name: file.suggestedFilename(), bytes: new Uint8Array(await readFile((await file.path())!)) };
}

function offered(t: { diagnostic(message: string): void }, input: string, formats: string[]) {
  t.diagnostic(`${input}: ${formats.join(" ")}`);
  for (const id of never) assert.ok(!formats.includes(id), `${id.toUpperCase()} is offered for ${input}`);
}

describe("the built page converts in the browser", { timeout: 600_000 }, () => {
  test("MP4 to WebM", async (t) => {
    if (skip) return t.skip(skip);
    const { page, errors } = await open();
    const formats = await pick(page, "clip.mp4");
    offered(t, "clip.mp4", formats);
    assert.ok(formats.includes("webm") && formats.includes("png"), "video and stills are offered");
    await convert(page, "webm");
    const { name, bytes } = await download(page, "#result-list a[download]");
    assert.equal(name, "clip.webm");
    assert.deepEqual([...bytes.subarray(0, 4)], [0x1a, 0x45, 0xdf, 0xa3], "an EBML header");
    assert.ok(ascii(bytes, 0, 64).includes("webm"), "the WebM doctype");
    assert.ok(bytes.length > 2000);
    assert.deepEqual(errors, []);
  });

  test("PNG to WebP", async (t) => {
    if (skip) return t.skip(skip);
    const { page, errors } = await open();
    const formats = await pick(page, "picture.png");
    offered(t, "picture.png", formats);
    assert.ok(!formats.includes("mp3") && !formats.includes("wav"), "a picture has no sound to write");
    await convert(page, "webp");
    const { name, bytes } = await download(page, "#result-list a[download]");
    assert.equal(name, "picture.webp");
    assert.equal(ascii(bytes, 0, 4), "RIFF");
    assert.equal(ascii(bytes, 8, 4), "WEBP");
    assert.deepEqual(errors, []);
  });

  test("MP3 to WAV", async (t) => {
    if (skip) return t.skip(skip);
    const { page, errors } = await open();
    const formats = await pick(page, "tone.mp3");
    offered(t, "tone.mp3", formats);
    assert.ok(!formats.includes("png") && !formats.includes("webm"), "sound alone makes no pictures here");
    await convert(page, "wav");
    const { name, bytes } = await download(page, "#result-list a[download]");
    assert.equal(name, "tone.wav");
    assert.equal(ascii(bytes, 0, 4), "RIFF");
    assert.equal(ascii(bytes, 8, 4), "WAVE");
    const view = new DataView(bytes.buffer, bytes.byteOffset);
    assert.equal(view.getUint16(22, true), 2, "two channels");
    assert.equal(view.getUint32(24, true), 44100, "the source's sample rate");
    // About a second of 16-bit stereo.
    assert.ok(bytes.length > 150_000 && bytes.length < 250_000, `${bytes.length} bytes`);
    assert.deepEqual(errors, []);
  });

  test("MP4 to MP3, with Mediabunny's encoder where the browser has none", async (t) => {
    if (skip) return t.skip(skip);
    const { page, errors } = await open();
    const formats = await pick(page, "clip.mp4");
    assert.ok(formats.includes("mp3"), "MP3 is offered");
    await convert(page, "mp3");
    const { name, bytes } = await download(page, "#result-list a[download]");
    assert.equal(name, "clip.mp3");
    const frame = bytes[0] === 0xff && (bytes[1]! & 0xe0) === 0xe0;
    assert.ok(ascii(bytes, 0, 3) === "ID3" || frame, "an ID3 tag or an MPEG audio frame");
    assert.ok(bytes.length > 4000, `${bytes.length} bytes`);
    assert.deepEqual(errors, []);
  });

  test("MP4 to a PNG still, and two files to WAV downloaded as one ZIP", async (t) => {
    if (skip) return t.skip(skip);
    const { page, errors } = await open();
    await pick(page, "clip.mp4");
    await convert(page, "png");
    const still = await download(page, "#result-list a[download]");
    assert.equal(still.name, "clip.png");
    assert.deepEqual([...still.bytes.subarray(0, 4)], [0x89, 0x50, 0x4e, 0x47]);
    const view = new DataView(still.bytes.buffer, still.bytes.byteOffset);
    assert.deepEqual([view.getUint32(16), view.getUint32(20)], [320, 240], "the clip's size");

    const formats = await pick(page, "tone.mp3");
    offered(t, "clip.mp4 and tone.mp3", formats);
    assert.ok(formats.includes("wav") && !formats.includes("png"), "only what both files can become");
    await convert(page, "wav", 2);
    const archive = await download(page, "#download-all");
    assert.equal(archive.name, "converted.zip");
    const files = unzipSync(archive.bytes);
    assert.deepEqual(Object.keys(files).sort(), ["clip.wav", "tone.wav"]);
    for (const bytes of Object.values(files)) assert.equal(ascii(bytes, 8, 4), "WAVE");
    assert.deepEqual(errors, []);
  });

  test("Markdown to HTML, with the page's own converter", async (t) => {
    if (skip) return t.skip(skip);
    const { page, errors } = await open();
    const markdown = "# Notes\n\nSome *emphasis* and a [link](https://example.com).\n";
    const formats = await pick(page, { name: "notes.md", mimeType: "text/markdown", buffer: Buffer.from(markdown) });
    offered(t, "notes.md", formats);
    assert.ok(formats.includes("html") && !formats.includes("mp4"), "text becomes text");
    await convert(page, "html");
    const { name, bytes } = await download(page, "#result-list a[download]");
    assert.equal(name, "notes.html");
    const html = new TextDecoder().decode(bytes);
    assert.match(html, /<h1[^>]*>Notes<\/h1>/);
    assert.match(html, /<em>emphasis<\/em>/);
    assert.deepEqual(errors, []);
  });

  test("PNG to PDF, and that PDF's page back to PNG", async (t) => {
    if (skip) return t.skip(skip);
    let { page, errors } = await open();
    await pick(page, "picture.png");
    await convert(page, "pdf");
    const pdf = await download(page, "#result-list a[download]");
    assert.equal(pdf.name, "picture.pdf");
    assert.equal(ascii(pdf.bytes, 0, 5), "%PDF-");
    assert.deepEqual(errors, []);

    ({ page, errors } = await open());
    const formats = await pick(page, { name: "picture.pdf", mimeType: "application/pdf", buffer: Buffer.from(pdf.bytes) });
    offered(t, "picture.pdf", formats);
    await convert(page, "png");
    const png = await download(page, "#result-list a[download]");
    assert.equal(png.name, "picture.png");
    assert.deepEqual([...png.bytes.subarray(0, 4)], [0x89, 0x50, 0x4e, 0x47]);
    const view = new DataView(png.bytes.buffer, png.bytes.byteOffset);
    // The page keeps the picture's shape, at the renderer's density.
    assert.equal(view.getUint32(16) * 48, view.getUint32(20) * 64, "4:3, as the picture was");
    assert.deepEqual(errors, []);
  });
});
