import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { compileFunction } from "node:vm";
import { transformSync } from "esbuild";
import { PDFDocument } from "pdf-lib";
import { imageTask } from "../src/images.ts";
import { createEngine } from "../src/plan.ts";
import type { History } from "../src/formats.ts";
import { remembers } from "../src/preference.ts";
import { learn, makeJob, selectionFor, type Job } from "../src/targets.ts";

const engine = createEngine(
  await WebAssembly.compile(await readFile(new URL("../assets/convert.wasm", import.meta.url))),
);
const entry = new URL("../src/choices.tsx", import.meta.url);
const require = createRequire(entry);
async function compile(url: URL) {
  const { code } = transformSync(await readFile(url, "utf8"), { loader: "tsx", jsx: "automatic", format: "cjs" });
  return compileFunction(code, ["require", "module"]);
}
const choices = await compile(entry);
const options = await compile(new URL("./options.tsx", entry));
const textResults = await compile(new URL("./text-results.tsx", entry));
const conversion = await compile(new URL("./conversion.ts", entry));

interface Control {
  id: string;
  value: string;
  content: string | { file: string };
  shortcut: object;
  title: string;
  text?: string;
  children: Control[];
  actions: Control;
  onChange(value: string | string[]): void;
  onAction(): Promise<void>;
  onSubmit(): void;
}

type PasteInput =
  string | string[] | ((signal: AbortSignal) => Promise<{ paths: string[]; dispose?: () => Promise<void> }>);

// Exercise the actual JSX titles and callbacks without opening Raycast or
// reading the system clipboard. Each JSX element returns its own props.
function mount(
  paths: string[],
  clipboard: PasteInput = "",
  runConversion = false,
  picked: string[] = [],
  memory: { history?: History; remembering?: boolean; confirms?: boolean[] } = {},
) {
  let history = memory.history ?? {};
  const confirms = memory.confirms ?? [];
  const state: unknown[] = [];
  let editing: unknown[] = [];
  let current = state;
  let index = 0;
  const jobs: Job[] = [];
  let reads = 0;
  let learned = 0;
  const copied: unknown[] = [];
  const toasts: { title: string }[] = [];
  let editor: object | undefined;
  const effects: (() => void | (() => void))[] = [];
  const cleanups: (() => void)[] = [];
  const unmount = () => {
    for (const cleanup of cleanups.splice(0)) cleanup();
  };
  const element = (_type: unknown, props: unknown) => props;
  const imports: Record<string, unknown> = {
    "@raycast/api": {
      Form: { Dropdown: {} },
      Action: { Style: { Destructive: "destructive" } },
      ActionPanel: {},
      Alert: { ActionStyle: { Destructive: "destructive" } },
      confirmAlert: async () => confirms.shift() ?? false,
      Icon: {},
      Color: {},
      Keyboard: { Shortcut: { Common: { Copy: "copy", Save: "save" } } },
      Clipboard: { readText: () => clipboard, copy: (content: unknown) => copied.push(content) },
      environment: { assetsPath: resolve("assets"), supportPath: resolve("assets") },
      Toast: { Style: {} },
      showToast: (toast: { title: string }) => {
        toasts.push(toast);
        return { hide: () => {} };
      },
      useNavigation: () => ({
        pop: () => {},
        push: (form: object) => {
          editing = [];
          editor = form;
        },
      }),
    },
    "react/jsx-runtime": { jsx: element, jsxs: element },
    react: {
      useMemo: (compute: () => unknown) => compute(),
      useRef: (initial: unknown) => (current[index++] ??= { current: initial }),
      useEffect: (effect: () => void | (() => void), deps: unknown[]) => {
        const key = index++;
        const previous = current[key] as unknown[] | undefined;
        if (!previous || deps.some((v, i) => v !== previous[i])) {
          current[key] = deps;
          effects.push(effect);
        }
      },
      useState: (initial: unknown) => {
        const key = index++;
        const state = current;
        if (!(key in state)) state[key] = initial;
        return [
          state[key],
          (next: unknown) => {
            state[key] = typeof next === "function" ? next(state[key]) : next;
          },
        ];
      },
    },
    "./conversion.ts": { useConversion: () => ({ run: (job: Job) => jobs.push(job) }) },
    "./selection.ts": { ...require("./selection.ts"), chooseFiles: async () => picked },
    "./clipboard.ts": {
      readPaste: (_: unknown, signal: AbortSignal) => {
        reads++;
        if (typeof clipboard === "function") return clipboard(signal);
        return typeof clipboard === "string" ? { paths: [], text: clipboard } : { paths: clipboard };
      },
    },
  };
  function load(fn: typeof choices) {
    const module = { exports: {} as Record<string, (props: object) => Control> };
    fn((id: string) => imports[id] ?? require(id), module);
    return module.exports;
  }
  const { Options } = load(options);
  imports["./options.tsx"] = { Options };
  const { TextResults } = load(textResults);
  imports["./text-results.tsx"] = { TextResults };
  if (runConversion) imports["./conversion.ts"] = load(conversion);
  const { ConvertForm } = load(choices);
  function render(settings = false) {
    index = 0;
    current = settings ? editing : state;
    const form =
      settings && editor
        ? "items" in editor
          ? TextResults(editor)
          : Options(editor)
        : ConvertForm({
            paths,
            engine,
            history,
            remembering: memory.remembering,
            onHistory: async (next: History) => {
              learned++;
              history = next;
            },
          });
    for (const effect of effects.splice(0)) {
      const cleanup = effect();
      if (cleanup) cleanups.push(cleanup);
    }
    const field = (id: string) => form.children?.find((item) => item?.id === id);
    const actions = [form.actions?.children].flat().filter(Boolean);
    const action = (title: string) => actions.find((item) => item.title === title)!;
    return {
      form,
      picker: field("format")!,
      field,
      actions,
      action,
      jobs,
      copied,
      toasts,
      reads,
      learned,
      history,
      unmount,
      editor,
    };
  }
  return render;
}

test("Choose Files is primary until a file is selected, and cancelling leaves paste optional", async () => {
  const cancelled = mount([], "", true);
  assert.equal(cancelled().actions[0].title, "Choose Files");
  await cancelled().actions[0].onAction();
  assert.equal(cancelled().reads, 0);
  assert.deepEqual(cancelled().field("files")?.value, []);
  const files = ["a.png", "b.jpg"];
  const render = mount([], "", true, files);
  const tip = render().form.children.find((child) => child?.text);
  assert.equal(tip?.title, "Tip");
  assert.equal(tip?.text, "Paste an image or video");
  assert.equal(render().actions[1].title, "Paste Image or Video");
  await render().actions[0].onAction();
  assert.equal(render().reads, 0);
  assert.deepEqual(render().field("files")?.value, files);
  assert.match(render().actions[0].title, /^Convert/);
  assert.ok(render().action("Paste Image or Video"));
  assert.equal(
    render().form.children.some((child) => child?.text),
    false,
  );
});

test("pasting images and videos offers the same conversions as uploading and waits for submit", async () => {
  for (const [file, format] of [
    ["image.png", "webp"],
    ["movie.mp4", "mp3"],
  ]) {
    const render = mount([], [file]);
    const paste = render().action("Paste Image or Video");
    assert.deepEqual(paste.shortcut, {
      Windows: { modifiers: ["ctrl"], key: "v" },
      macOS: { modifiers: ["cmd"], key: "v" },
    });
    assert.equal(render().reads, 0);
    await paste.onAction();
    assert.equal(render().reads, 1);
    assert.deepEqual(render().field("files")?.value, [file]);
    const upload = mount([]);
    upload().field("files")!.onChange([file]);
    assert.equal(render().picker.value, upload().picker.value);
    assert.deepEqual(render().picker.children, upload().picker.children);
    assert.deepEqual(render().jobs, []);
    assert.equal(render().editor, undefined);
    render().picker.onChange(format);
    render().actions[0].onSubmit();
    assert.equal(render().jobs[0].options.format.id, format);
    assert.deepEqual(render().jobs[0].paths, [file]);
  }
});

test("paste appends in order, ignores duplicates and keeps a compatible format", async () => {
  const render = mount(["selected.png"], ["second.jpg", "selected.png", "third.png"]);
  render().picker.onChange("webp");
  await render().action("Paste Image or Video").onAction();
  await render().action("Paste Image or Video").onAction();
  assert.deepEqual(render().field("files")?.value, ["selected.png", "second.jpg", "third.png"]);
  assert.equal(render().picker.value, "webp");
  assert.deepEqual(render().jobs, []);
});

test("the converter opens the picker without a launcher field or automatic conversion", async () => {
  const manifest = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
  const command = manifest.commands.find(({ name }: { name: string }) => name === "convert-files");
  assert.ok(command);
  assert.equal(command.arguments?.length ?? 0, 0);
  const render = mount(["clip.mp4"]);
  assert.deepEqual(render().field("files")?.value, ["clip.mp4"]);
  assert.ok(render().picker.children.some((item) => item.value === "mp3"));
  assert.deepEqual(render().jobs, []);
  assert.equal(render().reads, 0);
});

test("screenshots stay available until removed or the command closes, alongside ordinary files", async () => {
  const released: string[] = [];
  let number = 0;
  const render = mount(["selected.jpg"], async () => {
    const path = "shot" + ++number + ".png";
    return {
      paths: [path],
      dispose: async () => {
        released.push(path);
      },
    };
  });
  await render().action("Paste Image or Video").onAction();
  await render().action("Paste Image or Video").onAction();
  assert.deepEqual(render().field("files")?.value, ["selected.jpg", "shot1.png", "shot2.png"]);
  render().picker.onChange("webp");
  await render().action("Conversion Settings").onAction();
  assert.equal(render(true).field("destination")?.value, "source");
  assert.deepEqual(released, []);
  render().field("files")!.onChange(["selected.jpg", "shot2.png"]);
  assert.deepEqual(released, ["shot1.png"]);
  render().unmount();
  assert.deepEqual(released, ["shot1.png", "shot2.png"]);
});

test("a pasted image ranks Text first, while the same image selected or pasted as a file does not", async () => {
  const image = mount([], async () => ({ paths: ["Screenshot.png"], dispose: async () => {} }));
  await image().action("Paste Image or Video").onAction();
  assert.equal(image().picker.children[0].value, "txt");
  assert.equal(image().picker.value, "txt");
  const file = mount([], ["Screenshot.png"]);
  await file().action("Paste Image or Video").onAction();
  const selected = mount(["Screenshot.png"]);
  for (const render of [file, selected]) {
    assert.deepEqual(render().field("files")?.value, ["Screenshot.png"]);
    assert.equal(render().picker.value, "webp");
  }
});

test("cancelling paste discards a late screenshot and keeps the previous selection", async () => {
  let disposed = false;
  const render = mount(["selected.png"], async (signal) => {
    await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve()));
    return {
      paths: ["late.png"],
      dispose: async () => {
        disposed = true;
      },
    };
  });
  const pending = render().action("Paste Image or Video").onAction();
  await render().action("Cancel Paste").onAction();
  await pending;
  assert.equal(disposed, true);
  assert.deepEqual(render().field("files")?.value, ["selected.png"]);
  assert.deepEqual(render().toasts, []);
});

test("a screenshot only opens the text preview when Text is chosen and submitted", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "OpenCut explicit paste-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const pasted = join(directory, "paste.png");
  const path = join(directory, "render.pdf");
  const pdf = await PDFDocument.create();
  pdf.addPage([600, 240]).drawText("Extract this", { x: 45, y: 120, size: 32 });
  await writeFile(path, await pdf.save());
  await imageTask(resolve("assets"), { type: "pdf", task: "read", path, target: pasted, page: 0 });
  let disposed = false;
  const render = mount(
    [],
    async () => ({
      paths: [pasted],
      dispose: async () => {
        disposed = true;
      },
    }),
    true,
  );
  await render().action("Paste Image or Video").onAction();
  assert.equal(render().editor, undefined);
  assert.equal(render().learned, 0);
  assert.deepEqual(render().field("files")?.value, [pasted]);
  render().picker.onChange("txt");
  await render().action("Conversion Settings").onAction();
  assert.equal(render(true).field("destination")?.value, "downloads");
  render(true).action("Apply Settings").onSubmit();
  await render().actions[0].onSubmit();
  assert.equal(render(true).field("text")?.value, "Extract this");
  assert.deepEqual(render(true).field("destination")?.value, [join(homedir(), "Downloads")]);
  assert.equal(render().learned, 1);
  assert.deepEqual(render().copied, []);
  assert.equal(disposed, false);
  render().unmount();
  assert.equal(disposed, true);
  assert.deepEqual((await readdir(directory)).sort(), ["paste.png", "render.pdf"]);
});

test("pasting a document leaves it for the ordinary file picker", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "OpenCut document paste-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const path = join(directory, "notes.html");
  await writeFile(path, "<p>Notes</p>");
  const render = mount(["selected.jpg"], [path], true);
  await render().action("Paste Image or Video").onAction();
  assert.match(render().toasts.at(-1)!.title, /file picker/);
  assert.deepEqual(render().field("files")?.value, ["selected.jpg"]);
  assert.equal(render().learned, 0);
  assert.deepEqual(await readdir(directory), ["notes.html"]);
});

test("plain text paste with files selected still accepts upload requirements", async () => {
  const render = mount(["first.png"], "WEBP under 2 MB", true);
  await render().action("Paste Image or Video").onAction();
  assert.equal(render().picker.value, "webp");
  assert.ok(render().action("Clear Upload Requirements"));
});

test("Convert and Copy copies literal text, and the preview saves only on request", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "OpenCut preview-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const input = join(directory, "input.html");
  await writeFile(input, "<p>Paris &amp; London</p>");
  const render = mount([input], "", true);
  render().picker.onChange("txt");
  await render().action("Convert and Copy").onSubmit();
  assert.deepEqual(render().copied, ["Paris & London"]);
  assert.deepEqual(await readdir(directory), ["input.html"]);
  assert.equal(render(true).field("text")?.value, "Paris & London");
  render(true).field("text")!.onChange("Fixed **text**, verbatim");
  assert.equal(render(true).action("Copy Text").content, "Fixed **text**, verbatim");
  assert.equal(render(true).action("Paste Text in Active App").content, "Fixed **text**, verbatim");
  await render(true).action("Save as Text File").onAction();
  assert.equal(await readFile(join(directory, "input.txt"), "utf8"), "Fixed **text**, verbatim\n");
});

test("batch text keeps edits with the right file for Copy All and Save All", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "OpenCut batch text-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const paths = ["first", "second"].map((name) => join(directory, name + ".html"));
  await writeFile(paths[0], "<p>First</p>");
  await writeFile(paths[1], "<p>Second</p>");
  const render = mount(paths, "", true);
  render().picker.onChange("txt");
  await render().actions[0].onSubmit();
  assert.equal(render(true).field("text")?.value, "First");
  render(true).field("source")!.onChange("1");
  assert.equal(render(true).field("text")?.value, "Second");
  render(true).field("text")!.onChange("Edited");
  render(true).field("source")!.onChange("0");
  assert.equal(render(true).action("Copy Text").content, "First");
  assert.equal(render(true).action("Copy All Text").content, "First\n\nEdited");
  assert.deepEqual((await readdir(directory)).sort(), ["first.html", "second.html"]);
  await render(true).action("Save All as Text Files").onAction();
  assert.equal(await readFile(join(directory, "first.txt"), "utf8"), "First\n");
  assert.equal(await readFile(join(directory, "second.txt"), "utf8"), "Edited\n");
});

test("other formats copy the converted file and keep it available after the toast", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "OpenCut file copy-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const input = join(directory, "input.html");
  await writeFile(input, "<p>Hello</p>");
  const render = mount([input], "", true);
  render().picker.onChange("md");
  await render().action("Convert and Copy").onSubmit();
  const file = join(directory, "input.md");
  assert.deepEqual(render().copied, [{ file }]);
  assert.deepEqual(render().action("Copy input.md").content, { file });
  assert.equal(render().action("Convert and Copy"), undefined);
  render().picker.onChange("txt");
  assert.equal(render().action("Copy input.md"), undefined);
  assert.ok(render().action("Convert and Copy"));
  assert.equal(await readFile(file, "utf8"), "Hello\n");
});

test("the picker and submit action always label TXT as Text", () => {
  for (const files of [["song.wav"], ["clip.mp4"], ["scan.png"], ["paper.pdf"], ["scan.jpg", "song.wav"]]) {
    const render = mount(files);
    const { picker } = render();
    assert.equal(picker.children.find((item) => item.value === "txt")?.title, "Text");
    picker.onChange("txt");
    assert.equal(render().actions[0].title, files.length === 1 ? "Convert to Text" : "Convert All 2 to Text");
  }
});

test("the picker and settings agree when multiple inputs will produce one PDF", async () => {
  const render = mount(["report.pdf", "scan.jpg", "cover.pdf"]);
  render().picker.onChange("pdf");
  assert.equal(render().actions[0].title, "Convert to One PDF");
  assert.ok(render().action("Convert and Copy"));
  await render().action("Conversion Settings").onAction();
  assert.ok(render(true).action("Convert and Copy"));
  render().picker.onChange("png");
  assert.equal(render().action("Convert and Copy"), undefined);
  await render().action("Conversion Settings").onAction();
  assert.equal(render(true).action("Convert and Copy"), undefined);
});

test("Apply Settings keeps the chosen codec for this upload and clearing the rules restores the old settings", async () => {
  const render = mount(["clip.mkv"], "MP4 or MOV");
  render().picker.onChange("mp4");
  await render().action("Paste Upload Requirements").onAction();
  await render().action("Conversion Settings").onAction();
  render(true).field("encoding")!.onChange("av1");
  render(true).action("Apply Settings").onSubmit();
  render().actions[0].onSubmit();
  assert.equal(render().jobs[0].options.encoding, "av1");
  await render().action("Clear Upload Requirements").onAction();
  render().actions[0].onSubmit();
  assert.equal(render().jobs[1].options.encoding, "h264");
});

test("a temporary codec constraint suspends an incompatible size limit without erasing it", async () => {
  const render = mount(["clip.mkv"], "MP4 HEVC");
  render().picker.onChange("mp4");
  await render().action("Conversion Settings").onAction();
  render(true).field("size")!.onChange("5 MB");
  render(true).action("Apply Settings").onSubmit();
  await render().action("Paste Upload Requirements").onAction();
  render().actions[0].onSubmit();
  assert.equal(render().jobs[0].options.encoding, "hevc");
  assert.equal(render().jobs[0].options.maxBytes, undefined);
  await render().action("Clear Upload Requirements").onAction();
  render().actions[0].onSubmit();
  assert.equal(render().jobs[1].options.maxBytes, 5_000_000);
});

test("codec and sample controls follow the encoding under each filename", async () => {
  for (const [file, name, id, codec, quality, size] of [
    ["clip.mov", "mp4", "mp4", "hevc", true, false],
    ["clip.mov", "mp4", "mp4", "h264", true, true],
    ["clip.mp4", "mov", "mov", "prores", false, false],
    ["song.wav", "m4b", "m4a", "alac", false, false],
    ["song.wav", "m4r", "m4a", "aac", true, true],
    ["song.mp3", "wav", "wav", "pcm_f32le", false, false],
  ] as const) {
    const render = mount([file]);
    render().picker.onChange(name);
    await render().action("Conversion Settings").onAction();
    render(true).field("encoding")!.onChange(codec);
    assert.equal(Boolean(render(true).field("quality")), quality);
    assert.equal(Boolean(render(true).field("size")), size);
    render(true).action("Convert").onSubmit();
    const saved = render().jobs[0].options;
    assert.equal(saved.format.id, id);
    assert.equal(saved.suffix ?? saved.format.id, name);
    assert.equal(saved.encoding, codec);
  }
});

test("Forget My Formats shows only when formats are remembered, asks first, and starts the menu fresh", async () => {
  let history: History = {};
  for (let i = 0; i < 3; i++) {
    const job = makeJob(selectionFor(["clip.mp4"], engine, history), history, "gif")!;
    history = learn(history, job, new Set(["clip.mp4"]), engine.catalog);
  }
  const fresh = mount(["other.mp4"]);
  const usual = fresh().picker.value;
  assert.notEqual(usual, "gif");
  assert.equal(fresh().action("Forget My Formats"), undefined);

  // Remembering off ranks by the usual signals, but what is remembered can still be forgotten.
  const off = mount(["other.mp4"], "", false, [], { history, remembering: false });
  assert.equal(off().picker.value, usual);
  assert.ok(off().action("Forget My Formats"));

  const render = mount(["other.mp4"], "", false, [], { history, confirms: [false, true] });
  assert.equal(render().picker.value, "gif");
  await render().action("Forget My Formats").onAction();
  assert.equal(render().learned, 0);
  assert.equal(render().picker.value, "gif");
  await render().action("Forget My Formats").onAction();
  assert.equal(render().learned, 1);
  assert.equal(remembers(render().history), false);
  assert.equal(render().toasts.at(-1)?.title, "Forgot your formats");
  assert.equal(render().picker.value, usual);
  assert.equal(render().action("Forget My Formats"), undefined);
});
