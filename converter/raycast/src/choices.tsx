import {
  Action,
  ActionPanel,
  Alert,
  Clipboard,
  Color,
  confirmAlert,
  environment,
  Form,
  Icon,
  Keyboard,
  showToast,
  Toast,
  useNavigation,
} from "@raycast/api";
import { basename } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { useEffect, useMemo, useRef, useState } from "react";
import { message, pathKey, uniquePaths } from "./batch.ts";
import { readPaste } from "./clipboard.ts";
import { useConversion } from "./conversion.ts";
import { hintFor } from "./defaults.ts";
import {
  fileCount,
  formatTitle,
  formatKeywords,
  outputCount,
  outputExtension,
  type Source,
  type Conversion,
  type History,
} from "./formats.ts";
import { parseRequirements, type Requirements } from "./requirements.ts";
import { Options } from "./options.tsx";
import type { Engine } from "./plan.ts";
import { forget, remembers } from "./preference.ts";
import { destinationsFor, makeJob, selectionFor, type Settings } from "./targets.ts";
import { chooseFiles, eligibleFiles } from "./selection.ts";
import { TextResults } from "./text-results.tsx";

const outputIcons = {
  document: { source: Icon.Document, tintColor: Color.Blue },
  model: { source: Icon.Box, tintColor: Color.Purple },
  archive: { source: Icon.Archive, tintColor: Color.Orange },
  video: { source: Icon.FilmStrip, tintColor: Color.Purple },
  audio: { source: Icon.Waveform, tintColor: Color.Magenta },
  image: { source: Icon.Image, tintColor: Color.Blue },
  subtitle: { source: Icon.Text, tintColor: Color.Green },
};

export function warnUnsupported(files: string[]) {
  void showToast({
    style: Toast.Style.Failure,
    title: files.length === 1 ? `Can't convert ${basename(files[0])}` : `${files.length} unsupported files skipped`,
  });
}

// Probing can narrow a format's list of encoders. Compare the chosen
// settings, independent of the menu and the one-shot copy action.
function outputSettings(options: Conversion) {
  return { ...options, format: options.format.id, copy: false };
}

// A raw screenshot belongs to its row in the picker. Keep it through edits,
// conversions and retries, and never delete a file pasted from disk.
function releaseImages(images: Map<string, () => Promise<void>>, retained?: Set<string>) {
  for (const [path, dispose] of images) {
    if (retained?.has(path)) continue;
    images.delete(path);
    void dispose().catch(() => {});
  }
}

interface Props {
  paths: string[];
  ffmpegFolder?: string;
  engine: Engine;
  history: History;
  /** Whether past choices rank the menu and new ones are recorded. */
  remembering?: boolean;
  onHistory: (history: History) => Promise<void>;
}

export function ConvertForm({ paths: initial, ffmpegFolder, engine, history, remembering = true, onHistory }: Props) {
  const { push } = useNavigation();
  const [paths, setPaths] = useState(initial);
  const chooser = useRef<AbortController | null>(null);
  const [choosing, setChoosing] = useState<"dialog" | "paste">();
  const temporary = useRef(new Map<string, () => Promise<void>>());
  const isTemporary = (path: string) => temporary.current.has(pathKey(path));
  useEffect(() => {
    const images = temporary.current;
    return () => {
      chooser.current?.abort();
      chooser.current = null;
      releaseImages(images);
    };
  }, []);
  // Updating history after a save must not change any visible selection.
  const [suggestions, setSuggestions] = useState(history);
  const [settings, setSettings] = useState<Settings>({});
  const [upload, setUpload] = useState<{ rules: Requirements; settings: Settings }>();
  const requirements = upload?.rules;
  const [choice, setChoice] = useState<string>();
  const {
    busy: converting,
    run,
    cancel,
    retry,
    checked,
    last,
  } = useConversion({
    ffmpegFolder,
    engine,
    history,
    remembering,
    onHistory,
    onInvalidSettings: edit,
    isTemporary,
    onText: (items) => push(<TextResults items={items} />),
  });
  const busy = converting || !!choosing;
  const verified = checked?.paths === paths ? checked : undefined;
  // A screenshot is registered before it joins the paths, so the paths
  // decide which inputs were pasted.
  const selection = useMemo(() => {
    const pasted = new Set(paths.filter((path) => temporary.current.has(pathKey(path))));
    const past = remembering ? suggestions : forget(suggestions);
    return selectionFor(paths, verified?.engine ?? engine, past, verified?.files, requirements, pasted);
  }, [paths, engine, suggestions, remembering, verified, requirements]);
  const { count } = selection;
  const destinations = destinationsFor(selection, choice);
  const selected = destinations.some((target) => outputExtension(target) === choice) ? choice : undefined;
  const job = makeJob(selection, history, selected, upload?.settings ?? settings);
  const options = job?.options;
  const canCopy = options && outputCount(options.format, count) === 1;
  const combine = canCopy && count > 1;
  const outputs =
    last?.job.paths === paths && options && isDeepStrictEqual(outputSettings(last.job.options), outputSettings(options))
      ? last.outputs
      : [];

  function edit(initial: Conversion, files?: Source[]) {
    if (!job) return;
    // A combined output uses the first input's folder.
    const outputSources = outputCount(initial.format, count) === 1 ? paths.slice(0, 1) : paths;
    push(
      <Options
        count={count}
        temporaryCount={outputSources.filter(isTemporary).length}
        files={files ?? verified?.files}
        initial={initial}
        requirements={requirements}
        planner={verified?.engine.plan ?? engine.plan}
        onApply={apply}
        onConvert={(next) => {
          apply(next);
          return run({ ...job, options: next });
        }}
      />,
    );
  }

  function apply(options: Conversion) {
    const saved = { ...options, copy: false };
    const next = { ...(upload?.settings ?? settings), [options.format.id]: saved };
    if (upload) setUpload({ ...upload, settings: next });
    else setSettings(next);
  }

  function changeFiles(picked: string[]) {
    const { accepted: next, ignored } = eligibleFiles(uniquePaths(picked));
    if (ignored.length) warnUnsupported(ignored);
    if (paths.length === next.length && paths.every((path, i) => path === next[i])) return;
    const kept = new Set(next.map(pathKey));
    releaseImages(temporary.current, kept);
    if (!paths.some((path) => kept.has(pathKey(path)))) {
      setChoice(undefined);
      setSettings({});
      setUpload(undefined);
    } else if (options?.copy) apply(options);
    setSuggestions(history);
    setPaths(next);
  }

  async function pickFiles(from: "dialog" | "paste") {
    if (chooser.current || busy) return;
    const controller = new AbortController();
    const { signal } = controller;
    chooser.current = controller;
    setChoosing(from);
    try {
      if (from === "dialog") {
        const picked = await chooseFiles(environment.assetsPath, signal);
        if (picked.length && !signal.aborted) changeFiles(picked);
        return;
      }

      const pasted = await readPaste(Clipboard.read, signal, paths);
      if (signal.aborted) return await pasted.dispose?.();
      if (!pasted.paths.length && pasted.text?.trim() && paths.length) {
        setUploadRules(pasted.text);
        return;
      }
      if (pasted.dispose) {
        temporary.current.set(pathKey(pasted.paths[0]), pasted.dispose);
      } else if (
        !pasted.paths.length ||
        pasted.paths.some((path) => {
          const { family } = hintFor(path, engine.catalog);
          return family !== "image" && family !== "video";
        })
      ) {
        throw new Error("Paste an image or video. For other files, use the file picker.");
      }
      changeFiles([...paths, ...pasted.paths]);
    } catch (reason) {
      if (!signal.aborted)
        await showToast({
          style: Toast.Style.Failure,
          title: from === "paste" ? message(reason) : "Couldn’t open the file dialog. Use Add File instead.",
        });
    } finally {
      if (chooser.current === controller) {
        chooser.current = null;
        setChoosing(undefined);
      }
    }
  }

  // Keep a deliberate pick when adding compatible files. If it no longer
  // fits, tell the user what changed. A temporary upload rule can be cleared.
  useEffect(() => {
    if (choice && !selected && !requirements && options) {
      setChoice(undefined);
      if (!verified)
        void showToast({
          style: Toast.Style.Failure,
          title: `${formatTitle({ id: choice })} isn't available for every file`,
          message: `Switched to ${formatTitle(options)}.`,
        });
    }
  }, [choice, selected, requirements, options, verified]);

  function setUploadRules(raw: string) {
    // Keep edits within this upload. Clearing it restores the whole previous
    // set of choices, including settings the site temporarily ruled out.
    setUpload({ rules: parseRequirements(engine.catalog, raw), settings });
  }

  async function pasteRequirements() {
    try {
      setUploadRules((await Clipboard.readText()) ?? "");
    } catch (error) {
      await showToast({ style: Toast.Style.Failure, title: message(error) });
    }
  }

  const pasteAction = (
    <Action
      title="Paste Image or Video"
      icon={Icon.Clipboard}
      shortcut={{
        Windows: { modifiers: ["ctrl"], key: "v" },
        macOS: { modifiers: ["cmd"], key: "v" },
      }}
      onAction={() => pickFiles("paste")}
    />
  );
  const clearAction = requirements && (
    <Action title="Clear Upload Requirements" icon={Icon.XMarkCircle} onAction={() => setUpload(undefined)} />
  );

  // Start the menu fresh. Settings chosen for each format are kept.
  async function forgetFormats() {
    const confirmed = await confirmAlert({
      title: "Forget your formats?",
      message: "Convert to goes back to its usual order. Settings for each format are kept.",
      primaryAction: { title: "Forget", style: Alert.ActionStyle.Destructive },
    });
    if (!confirmed) return;
    const next = forget(history);
    setSuggestions(next);
    try {
      await onHistory(next);
      await showToast({ style: Toast.Style.Success, title: "Forgot your formats" });
    } catch (reason) {
      await showToast({ style: Toast.Style.Failure, title: "Couldn’t forget your formats", message: message(reason) });
    }
  }
  const forgetAction = remembers(history) && (
    <Action title="Forget My Formats" icon={Icon.Trash} style={Action.Style.Destructive} onAction={forgetFormats} />
  );

  const formatField = options && (
    <Form.Dropdown
      key="format"
      id="format"
      title="Convert to"
      placeholder="Search formats…"
      autoFocus
      storeValue={false}
      value={outputExtension(options)}
      onChange={(name) => {
        if (!busy && name !== outputExtension(options) && destinations.some((d) => outputExtension(d) === name))
          setChoice(name);
      }}
    >
      {destinations.map((destination) => (
        <Form.Dropdown.Item
          key={outputExtension(destination)}
          value={outputExtension(destination)}
          title={formatTitle(destination)}
          icon={outputIcons[destination.format.kind]}
          keywords={formatKeywords(destination.format, destination.suffix)}
        />
      ))}
    </Form.Dropdown>
  );
  // Keep the destination within reach even if the native picker expands to 150 rows.
  const longList = paths.length > 5;
  const error =
    !paths.length || job
      ? undefined
      : requirements
        ? "No shared format fits. Clear the upload requirements or remove a file."
        : count > 1
          ? "These files need separate conversions."
          : "No available format for this file.";

  return (
    <Form
      isLoading={busy}
      actions={
        busy ? (
          <ActionPanel>
            <Action
              title={choosing === "paste" ? "Cancel Paste" : choosing ? "Cancel Selection" : "Cancel Conversion"}
              icon={Icon.Stop}
              onAction={choosing ? () => chooser.current?.abort() : cancel}
            />
          </ActionPanel>
        ) : job && options ? (
          <ActionPanel>
            <Action.SubmitForm
              title={
                options.copy
                  ? "Convert and Copy"
                  : combine
                    ? "Convert to One PDF"
                    : `Convert ${count > 1 ? "All " + count + " " : ""}to ${formatTitle(options)}`
              }
              icon={options.copy ? Icon.Clipboard : Icon.Check}
              onSubmit={() => {
                apply(options);
                return run(job);
              }}
            />
            {canCopy && !options.copy && !outputs.length && (
              <Action.SubmitForm
                title="Convert and Copy"
                icon={Icon.Clipboard}
                shortcut={Keyboard.Shortcut.Common.Copy}
                onSubmit={() => run({ ...job, options: { ...options, copy: true } })}
              />
            )}
            {outputs.length === 1 && (
              <Action.CopyToClipboard
                title={`Copy ${basename(outputs[0].path)}`}
                content={{ file: outputs[0].path }}
                shortcut={Keyboard.Shortcut.Common.Copy}
              />
            )}
            {outputs.length > 1 && (
              <ActionPanel.Submenu title="Copy Converted File" icon={Icon.Clipboard}>
                {outputs.map(({ path }) => (
                  <Action.CopyToClipboard key={path} title={basename(path)} content={{ file: path }} />
                ))}
              </ActionPanel.Submenu>
            )}
            <Action
              title="Conversion Settings"
              icon={Icon.Gear}
              shortcut={Keyboard.Shortcut.Common.Edit}
              onAction={() => edit(options)}
            />
            {clearAction}
            {pasteAction}
            <Action title="Paste Upload Requirements" icon={Icon.Text} onAction={pasteRequirements} />
            {retry &&
              retry.requirements === requirements &&
              outputExtension(retry.options) === outputExtension(options) &&
              retry.options.encoding === options.encoding &&
              retry.paths.every((path) => paths.includes(path)) && (
                <Action
                  title={`Retry ${fileCount(retry.paths.length)}`}
                  icon={Icon.Repeat}
                  onAction={() => run(retry)}
                />
              )}
            {forgetAction}
          </ActionPanel>
        ) : (
          <ActionPanel>
            {clearAction ?? <Action title="Choose Files" icon={Icon.Folder} onAction={() => pickFiles("dialog")} />}
            {pasteAction}
            {forgetAction}
          </ActionPanel>
        )
      }
    >
      {longList && formatField}
      {requirements && <Form.Description title="Upload" text={requirements.description} />}
      <Form.FilePicker
        id="files"
        title="Files"
        value={paths}
        allowMultipleSelection
        canChooseDirectories={false}
        storeValue={false}
        autoFocus={!paths.length}
        error={error}
        onChange={(picked) => {
          if (!busy) changeFiles(picked);
        }}
      />
      {!paths.length && <Form.Description title="Tip" text="Paste an image or video" />}
      {!longList && formatField}
    </Form>
  );
}
