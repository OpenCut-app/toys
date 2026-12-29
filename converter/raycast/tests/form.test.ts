import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { test } from "node:test";
import { compileFunction } from "node:vm";
import { transformSync } from "esbuild";
import { createEngine } from "../src/plan.ts";
import type { Job } from "../src/targets.ts";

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

interface Control {
  id: string;
  value: string;
  title: string;
  children: Control[];
  actions: Control;
  onChange(value: string): void;
  onAction(): Promise<void>;
  onSubmit(): void;
}

// Exercise the actual JSX titles and callbacks without opening Raycast or
// reading any selected files. Each JSX element returns its own props.
function mount(paths: string[], clipboard = "") {
  const state: unknown[] = [];
  let editing: unknown[] = [];
  let current = state;
  let index = 0;
  const jobs: Job[] = [];
  let editor: object;
  const element = (_type: unknown, props: unknown) => props;
  const imports: Record<string, unknown> = {
    "@raycast/api": {
      Form: { Dropdown: {} },
      Action: {},
      Icon: {},
      Color: {},
      Keyboard: { Shortcut: { Common: {} } },
      Clipboard: { readText: () => clipboard },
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
      useRef: () => ({}),
      useEffect: () => {},
      useState: (initial: unknown) => {
        const key = index++;
        const state = current;
        if (!(key in state)) state[key] = initial;
        return [
          state[key],
          (next: unknown) => {
            state[key] = next;
          },
        ];
      },
    },
    "./conversion.ts": { useConversion: () => ({ run: (job: Job) => jobs.push(job) }) },
  };
  function load(fn: typeof choices) {
    const module = { exports: {} as Record<string, (props: object) => Control> };
    fn((id: string) => imports[id] ?? require(id), module);
    return module.exports;
  }
  const { Options } = load(options);
  imports["./options.tsx"] = { Options };
  const { ConvertForm } = load(choices);
  function render(settings = false) {
    index = 0;
    current = settings ? editing : state;
    const form = settings ? Options(editor) : ConvertForm({ paths, engine, history: {}, ignored: [] });
    const field = (id: string) => form.children.find((item) => item?.id === id);
    const actions = form.actions.children.filter(Boolean);
    const action = (title: string) => actions.find((item) => item.title === title)!;
    return { picker: field("format")!, field, actions, action, jobs };
  }
  return render;
}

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
