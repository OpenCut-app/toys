// The page: pick files, see what this browser can make of them, convert,
// download. Plain DOM; every choice comes from the catalog and the offer.
import { zip } from "fflate";
import { createCatalog, encodingFor, type Format, type Settings } from "../../host/engine.ts";
import { createBackend } from "./backend.ts";
import { combine, convertFile, type Converter, type Output } from "./convert.ts";
import { inspect, type Source } from "./inspect.ts";
import { bytes, formatTitle, grouped, message, outputCount, parseHeight, parseLimit, uniqueName } from "./names.ts";
import { createOperations } from "./operations/index.ts";

interface Entry {
  file: File;
  source?: Source;
  error?: string;
  reading: boolean;
  controller: AbortController;
}

interface Result {
  name: string;
  output?: Output & { url: string };
  error?: string;
}

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const ui = {
  drop: $("drop"),
  files: $<HTMLInputElement>("files"),
  status: $("status"),
  selection: $("selection"),
  fileList: $("file-list"),
  clear: $<HTMLButtonElement>("clear"),
  choose: $("choose"),
  search: $<HTMLInputElement>("search"),
  formats: $("formats"),
  noFormats: $("no-formats"),
  settings: $("settings"),
  encodingField: $("encoding-field"),
  encoding: $<HTMLSelectElement>("encoding"),
  qualityField: $("quality-field"),
  quality: $<HTMLSelectElement>("quality"),
  heightField: $("height-field"),
  height: $<HTMLInputElement>("height"),
  limitField: $("limit-field"),
  limit: $<HTMLInputElement>("limit"),
  convert: $<HTMLButtonElement>("convert"),
  cancel: $<HTMLButtonElement>("cancel"),
  summary: $("summary"),
  progress: $("progress"),
  results: $("results"),
  resultList: $("result-list"),
  downloadAll: $<HTMLButtonElement>("download-all"),
};

let converter: Converter | undefined;
let entries: Entry[] = [];
let results: Result[] = [];
let chosen: string | undefined;
let running: AbortController | undefined;
let reading = Promise.resolve();

function status(text: string) {
  ui.status.textContent = text;
}

async function loadEngine() {
  const response = await fetch(new URL(`${import.meta.env.BASE_URL}convert.wasm`, document.baseURI));
  if (!response.ok) throw new Error("The conversion engine is missing from this site.");
  return WebAssembly.compile(await response.arrayBuffer());
}

async function start() {
  try {
    const [wasm, backend, operations] = await Promise.all([loadEngine(), createBackend(), createOperations()]);
    const catalog = createCatalog(wasm, { media: backend.capabilities, operations: operations.names });
    converter = { backend, operations, catalog };
    status(entries.length ? "" : "Ready. Choose files to see what they can become.");
    document.body.dataset.ready = "true";
    for (const entry of entries) read(entry);
  } catch (error) {
    status(`This browser can’t run the converter: ${message(error)}`);
    document.body.dataset.ready = "failed";
  }
}

// ---- Files ----

function add(files: Iterable<File>) {
  const added = [...files].map((file): Entry => ({ file, reading: true, controller: new AbortController() }));
  if (!added.length) return;
  entries = [...entries, ...added];
  if (converter && !running) status("");
  renderFiles();
  renderChoices();
  if (converter) for (const entry of added) read(entry);
}

// One file at a time: decoding several large files at once only competes for memory.
function read(entry: Entry) {
  reading = reading.then(async () => {
    if (!entries.includes(entry) || !converter) return;
    try {
      entry.source = await inspect(converter, entry.file, entry.controller.signal);
    } catch (error) {
      entry.error = message(error);
    }
    entry.reading = false;
    if (!entries.includes(entry)) return;
    renderFiles();
    renderChoices();
  });
}

function remove(entry: Entry) {
  entry.controller.abort();
  entries = entries.filter((e) => e !== entry);
  renderFiles();
  renderChoices();
}

function describe(source: Source) {
  const parts: string[] = [];
  const kind = { image: "Picture", video: "Video", audio: "Audio", subtitle: "Subtitles", document: "PDF", markup: "Text", archive: "Archive", model: "3D model" }[source.kind];
  parts.push(kind);
  if (source.pages && source.pages.length > 1) parts.push(`${source.pages.length} pages`);
  else if (source.picture?.width) parts.push(`${source.picture.width}×${source.picture.height}`);
  if (source.durationMs) parts.push(`${(source.durationMs / 1000).toFixed(1)} s`);
  if (source.kind === "video" && !source.sound) parts.push("no sound");
  return parts.join(" · ");
}

function renderFiles() {
  ui.selection.hidden = !entries.length;
  ui.fileList.replaceChildren(
    ...entries.map((entry) => {
      const item = element("li", { class: "file" + (entry.error ? " failed" : "") });
      const text = element("div", { class: "file-text" });
      text.append(element("span", { class: "name" }, entry.file.name));
      const detail = entry.reading ? "Reading…" : entry.error ? entry.error : describe(entry.source!);
      text.append(element("span", { class: "detail" }, `${bytes(entry.file.size)} · ${detail}`));
      const button = element("button", { type: "button", class: "icon", "aria-label": `Remove ${entry.file.name}` }, "×");
      button.addEventListener("click", () => remove(entry));
      button.disabled = Boolean(running);
      item.append(text, button);
      return item;
    }),
  );
}

// ---- Formats and settings ----

const ready = () => entries.flatMap((entry) => (entry.source ? [entry.source] : []));

function available(): Format[] {
  const sources = ready();
  if (!converter || !sources.length) return [];
  return [...converter.catalog.outputs(...sources).values()];
}

function selectedFormat() {
  return available().find((format) => format.id === chosen);
}

function renderChoices() {
  const sources = ready();
  const formats = available();
  ui.choose.hidden = !sources.length;
  if (chosen && !formats.some((format) => format.id === chosen)) chosen = undefined;
  const groups = grouped(formats, ui.search.value);
  ui.noFormats.hidden = groups.length > 0;
  ui.noFormats.textContent = formats.length
    ? "No format matches that search."
    : "This browser can’t convert this selection. Try fewer or different files.";
  ui.formats.replaceChildren(
    ...groups.map((group) => {
      const set = element("fieldset", { class: "group" });
      set.append(element("legend", {}, group.title));
      const chips = element("div", { class: "chips" });
      for (const format of group.formats) {
        const label = element("label", { class: "chip" });
        const input = element("input", { type: "radio", name: "format", value: format.id, "data-format": format.id });
        input.checked = format.id === chosen;
        input.disabled = Boolean(running);
        input.addEventListener("change", () => {
          chosen = format.id;
          renderSettings(true);
        });
        label.append(input, element("span", {}, formatTitle(format.id)));
        chips.append(label);
      }
      set.append(chips);
      return set;
    }),
  );
  renderSettings(false);
}

function renderSettings(changed: boolean) {
  const format = selectedFormat();
  ui.settings.hidden = !format;
  if (format) {
    if (changed || ui.encoding.dataset.for !== format.id) {
      ui.encoding.dataset.for = format.id;
      ui.encoding.replaceChildren(
        ...format.encodings.map((encoding) => element("option", { value: encoding.codec }, encoding.label || encoding.codec)),
      );
    }
    const encoding = encodingFor({ format, encoding: ui.encoding.value || undefined });
    ui.encodingField.hidden = format.encodings.length < 2;
    ui.qualityField.hidden = encoding.fixed_quality;
    ui.heightField.hidden = format.kind !== "image" && format.kind !== "video";
    ui.limitField.hidden = !encoding.size_limit;
  }
  const sources = ready();
  const pending = entries.some((entry) => entry.reading);
  ui.convert.disabled = !format || !sources.length || Boolean(running) || pending;
  ui.summary.textContent = !format
    ? sources.length
      ? "Choose a format."
      : ""
    : outputCount(format, sources.length) === 1 && sources.length > 1
      ? `One ${formatTitle(format.id)} from ${sources.length} files`
      : `${sources.length} file${sources.length === 1 ? "" : "s"} to ${formatTitle(format.id)}`;
}

function settings(): Settings {
  const format = selectedFormat();
  if (!format) throw new Error("Choose a format.");
  const encoding = encodingFor({ format, encoding: ui.encoding.value || undefined });
  return {
    format,
    encoding: format.setting ? encoding.codec : undefined,
    quality: Number(ui.quality.value) || 82,
    height: !ui.heightField.hidden && ui.height.value.trim() ? parseHeight(ui.height.value) : undefined,
    maxBytes: !ui.limitField.hidden && ui.limit.value.trim() ? parseLimit(ui.limit.value) : undefined,
  };
}

// ---- Converting ----

function setProgress(fraction: number | undefined) {
  ui.progress.hidden = fraction === undefined;
  const percent = Math.round(Math.min(1, Math.max(0, fraction ?? 0)) * 100);
  ui.progress.setAttribute("aria-valuenow", String(percent));
  ui.progress.style.setProperty("--done", `${percent}%`);
}

function clearResults() {
  for (const result of results) if (result.output) URL.revokeObjectURL(result.output.url);
  results = [];
  renderResults();
}

async function run() {
  if (!converter || running) return;
  let options: Settings;
  try {
    options = settings();
  } catch (error) {
    status(message(error));
    return;
  }
  const sources = ready();
  clearResults();
  const controller = new AbortController();
  running = controller;
  const { signal } = controller;
  ui.cancel.hidden = false;
  renderFiles();
  renderChoices();
  setProgress(0);
  const taken = new Set<string>();
  const keep = (output: Output) => {
    const name = uniqueName(output.name, taken);
    results.push({ name, output: { ...output, name, url: URL.createObjectURL(output.blob) } });
  };
  const title = formatTitle(options.format.id);
  try {
    if (outputCount(options.format, sources.length) === 1 && sources.length > 1) {
      status(`Combining ${sources.length} files into one ${title}…`);
      keep(await combine(converter, sources, options, { signal, progress: setProgress }));
    } else {
      for (const [index, source] of sources.entries()) {
        signal.throwIfAborted();
        status(sources.length > 1 ? `Converting ${index + 1} of ${sources.length} to ${title}…` : `Converting to ${title}…`);
        const progress = (fraction: number) => setProgress((index + fraction) / sources.length);
        try {
          const companions = entries.map((entry) => entry.file).filter((file) => file !== source.file);
          for (const output of await convertFile(converter, source, options, { signal, progress }, companions)) keep(output);
        } catch (error) {
          if (signal.aborted) throw error;
          results.push({ name: source.file.name, error: message(error) });
        }
        renderResults();
      }
    }
    const done = results.filter((result) => result.output).length;
    const failed = results.length - done;
    status(failed ? `Converted ${done}, ${failed} failed.` : `Converted to ${title}.`);
  } catch (error) {
    status(signal.aborted ? "Conversion cancelled." : message(error));
  } finally {
    running = undefined;
    ui.cancel.hidden = true;
    setProgress(undefined);
    renderFiles();
    renderChoices();
    renderResults();
  }
}

function renderResults() {
  ui.results.hidden = !results.length;
  const saved = results.filter((result) => result.output);
  ui.downloadAll.hidden = saved.length < 2;
  ui.resultList.replaceChildren(
    ...results.map((result) => {
      const item = element("li", { class: "file" + (result.error ? " failed" : "") });
      const text = element("div", { class: "file-text" });
      text.append(element("span", { class: "name" }, result.name));
      text.append(element("span", { class: "detail" }, result.output ? bytes(result.output.blob.size) : result.error!));
      item.append(text);
      if (result.output) {
        const link = element("a", { class: "button", href: result.output.url, download: result.name }, "Download");
        link.setAttribute("aria-label", `Download ${result.name}`);
        item.append(link);
      }
      return item;
    }),
  );
}

async function downloadAll() {
  const saved = results.flatMap((result) => (result.output ? [result.output] : []));
  const files: Record<string, Uint8Array> = {};
  for (const output of saved) files[output.name] = new Uint8Array(await output.blob.arrayBuffer());
  // Media is compressed already; storing it is as small and much faster.
  const archive = await new Promise<Uint8Array>((resolve, reject) =>
    zip(files, { level: 0 }, (error, data) => (error ? reject(error) : resolve(data))),
  );
  const url = URL.createObjectURL(new Blob([archive as Uint8Array<ArrayBuffer>], { type: "application/zip" }));
  const link = element("a", { href: url, download: "converted.zip" });
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

// ---- Wiring ----

function element<K extends keyof HTMLElementTagNameMap>(tag: K, attributes: Record<string, string> = {}, text?: string) {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
  if (text !== undefined) node.textContent = text;
  return node;
}

ui.files.addEventListener("change", () => {
  add(ui.files.files ?? []);
  ui.files.value = "";
});
ui.clear.addEventListener("click", () => {
  for (const entry of entries) entry.controller.abort();
  entries = [];
  renderFiles();
  renderChoices();
});
ui.search.addEventListener("input", renderChoices);
ui.encoding.addEventListener("change", () => renderSettings(false));
ui.convert.addEventListener("click", run);
ui.cancel.addEventListener("click", () => running?.abort());
ui.downloadAll.addEventListener("click", () => downloadAll().catch((error) => status(message(error))));

// The whole window takes a drop, so a near miss never opens the file instead.
let depth = 0;
window.addEventListener("dragenter", (event) => {
  if (!event.dataTransfer?.types.includes("Files")) return;
  depth++;
  ui.drop.classList.add("over");
});
window.addEventListener("dragleave", () => {
  if (--depth <= 0) {
    depth = 0;
    ui.drop.classList.remove("over");
  }
});
window.addEventListener("dragover", (event) => event.preventDefault());
window.addEventListener("drop", (event) => {
  event.preventDefault();
  depth = 0;
  ui.drop.classList.remove("over");
  if (!running) add(event.dataTransfer?.files ?? []);
});

start();
