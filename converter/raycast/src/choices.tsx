import {
  Action,
  ActionPanel,
  Clipboard,
  Color,
  Form,
  Icon,
  Keyboard,
  showToast,
  Toast,
  useNavigation,
} from "@raycast/api";
import { basename } from "node:path";
import { useEffect, useMemo, useRef, useState } from "react";
import { message, uniquePaths } from "./batch.ts";
import { useConversion } from "./conversion.ts";
import {
  fileCount,
  formatTitle,
  formatKeywords,
  outputCount,
  outputExtension,
  parseTarget,
  settingsFor,
  type Source,
  type Conversion,
  type History,
} from "./formats.ts";
import { parseRequirements, type Requirements } from "./requirements.ts";
import { Options } from "./options.tsx";
import type { Engine } from "./plan.ts";
import { destinationsFor, makeJob, selectionFor, type Settings } from "./targets.ts";
import { eligibleFiles } from "./selection.ts";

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

interface Props {
  paths: string[];
  ffmpegFolder?: string;
  ignored: string[];
  engine: Engine;
  history: History;
  target?: string;
  onHistory: (history: History) => Promise<void>;
}

export function ConvertForm({ paths: initial, ignored, ffmpegFolder, engine, history, target, onHistory }: Props) {
  const { push } = useNavigation();
  const [paths, setPaths] = useState(initial);
  // Updating history after a save must not change any visible selection.
  const [suggestions, setSuggestions] = useState(history);
  const [settings, setSettings] = useState<Settings>({});
  const [upload, setUpload] = useState<{ rules: Requirements; settings: Settings }>();
  const requirements = upload?.rules;
  const [choice, setChoice] = useState<string>();
  const { busy, run, cancel, retry, checked } = useConversion({
    ffmpegFolder,
    engine,
    history,
    onHistory,
    onInvalidSettings: edit,
  });
  const verified = checked?.paths === paths ? checked : undefined;
  const selection = useMemo(
    () => selectionFor(paths, verified?.engine ?? engine, suggestions, verified?.files, requirements),
    [paths, engine, suggestions, verified, requirements],
  );
  const { count } = selection;
  const destinations = destinationsFor(selection, choice);
  const selected = destinations.some((target) => outputExtension(target) === choice) ? choice : undefined;
  const job = makeJob(selection, history, selected, upload?.settings ?? settings);
  const options = job?.options;
  const canCopy = options && outputCount(options.format, count) === 1;
  const combine = canCopy && count > 1;

  function edit(initial: Conversion, files?: Source[]) {
    if (!job) return;
    push(
      <Options
        count={count}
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
    if (busy) return;
    const { accepted: next, ignored } = eligibleFiles(uniquePaths(picked));
    if (ignored.length) warnUnsupported(ignored);
    if (paths.length === next.length && paths.every((path, i) => path === next[i])) return;
    const kept = new Set(next);
    if (!paths.some((path) => kept.has(path))) {
      setChoice(undefined);
      setSettings({});
      setUpload(undefined);
    } else if (options?.copy) apply(options);
    setSuggestions(history);
    setPaths(next);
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
      title="Paste Upload Requirements"
      icon={Icon.Clipboard}
      shortcut={{
        Windows: { modifiers: ["ctrl"], key: "v" },
        macOS: { modifiers: ["cmd"], key: "v" },
      }}
      onAction={pasteRequirements}
    />
  );
  const clearAction = requirements && (
    <Action title="Clear Upload Requirements" icon={Icon.XMarkCircle} onAction={() => setUpload(undefined)} />
  );

  // Only an exact match on the entire launch selection may run unattended.
  const shortcut = useRef(target);
  useEffect(() => {
    if (!shortcut.current || !paths.length) return;
    const raw = shortcut.current;
    shortcut.current = undefined;
    try {
      let parsed;
      try {
        parsed = parseTarget(engine.catalog, raw, count);
      } catch (error) {
        if (!/[\s,/<≤]/.test(raw)) throw error;
        setUploadRules(raw);
        return;
      }
      const { format, ...limits } = parsed;
      if (!format) return;
      const requested = { ...settingsFor(format, history), ...limits };
      const name = outputExtension(requested);
      const next = makeJob(selection, history, name, { [format.id]: requested });
      if (!next) throw new Error(`Choose a different format for ${fileCount(paths.length)}.`);
      const autoRun = !ignored.length && paths === initial;
      setChoice(name);
      setSettings({ [format.id]: { ...requested, copy: !autoRun && requested.copy } });
      if (autoRun) void run(next);
    } catch (reason) {
      void showToast({ style: Toast.Style.Failure, title: message(reason) });
    }
  }, [selection, engine, history, paths, initial, ignored, count, run]);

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
      navigationTitle="Convert Files"
      isLoading={busy}
      actions={
        busy ? (
          <ActionPanel>
            <Action title="Cancel Conversion" icon={Icon.Stop} onAction={cancel} />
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
            {canCopy && !options.copy && (
              <Action.SubmitForm
                title="Convert and Copy"
                icon={Icon.Clipboard}
                onSubmit={() => run({ ...job, options: { ...options, copy: true } })}
              />
            )}
            <Action
              title="Conversion Settings"
              icon={Icon.Gear}
              shortcut={Keyboard.Shortcut.Common.Edit}
              onAction={() => edit(options)}
            />
            {clearAction}
            {pasteAction}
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
          </ActionPanel>
        ) : requirements ? (
          <ActionPanel>
            {clearAction}
            {pasteAction}
          </ActionPanel>
        ) : undefined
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
        onChange={changeFiles}
      />
      {!longList && formatField}
    </Form>
  );
}
