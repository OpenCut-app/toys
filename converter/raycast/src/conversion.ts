import { Clipboard, environment, openExtensionPreferences, showInFinder, showToast, Toast } from "@raycast/api";
import { stat } from "node:fs/promises";
import { basename } from "node:path";
import { useEffect, useRef, useState } from "react";
import { convertedSources, convertFiles, inspectFiles, message, remaining, selectionError } from "./batch.ts";
import type { ExtractedText, Output } from "./encode.ts";
import { fileCount, formatTitle, type Conversion, type History, type Source } from "./formats.ts";
import { canReuseSource, createEngine, type Engine } from "./plan.ts";
import { findTools, localTools, needsMediaTools, MissingTools } from "./probe.ts";
import { canInstallMediaTools, installMediaTools } from "./downloads.ts";
import { learn, type Checked, type Job } from "./targets.ts";

interface Context {
  ffmpegFolder?: string;
  engine: Engine;
  history: History;
  remembering?: boolean;
  onHistory: (history: History) => Promise<void>;
  onInvalidSettings: (options: Conversion, files: Source[]) => void;
  isTemporary: (path: string) => boolean;
  onText: (items: ExtractedText[]) => void;
}

async function checkSettings(files: Source[], options: Conversion, engine: Engine, fixed: boolean) {
  if (options.location === "custom" && options.format.id !== "txt") {
    const exists =
      options.folder &&
      (await stat(options.folder).then(
        (item) => item.isDirectory(),
        () => false,
      ));
    if (!exists) return { ...options, folder: undefined };
  }
  for (const file of files) {
    try {
      if (!canReuseSource(file, options, files.length)) engine.plan(file, options);
    } catch (reason) {
      if (!fixed && (options.height || options.width || options.maxBytes)) return options;
      throw new Error(`${basename(file.path)} — ${message(reason)}`);
    }
  }
}

export function useConversion({
  ffmpegFolder,
  engine,
  history,
  remembering = true,
  onHistory,
  onInvalidSettings,
  isTemporary,
  onText,
}: Context) {
  const active = useRef<AbortController | null>(null);
  const preferences = useRef(history);
  const [busy, setBusy] = useState(false);
  const [retry, setRetry] = useState<Job>();
  const [checked, setChecked] = useState<Checked>();
  const [last, setLast] = useState<{ job: Job; outputs: Output[] }>();

  // Forgetting replaces the saved formats between conversions. The next
  // job must build on that, never on what this form loaded with.
  useEffect(() => {
    preferences.current = history;
  }, [history]);

  useEffect(
    () => () => {
      active.current?.abort();
      active.current = null;
    },
    [],
  );

  async function run(job: Job, setup = false) {
    if (active.current) return;
    const controller = new AbortController();
    const { signal } = controller;
    active.current = controller;
    setBusy(true);
    let toast: Toast | undefined;
    try {
      const { paths, options } = job;
      const target = formatTitle(options);
      const titleText = `Converting to ${target}…`;
      setRetry(undefined);
      toast = await showToast({
        style: Toast.Style.Animated,
        title: titleText,
        primaryAction: { title: "Cancel", onAction: () => controller.abort() },
      });
      signal.throwIfAborted();
      const cache = environment.supportPath;
      if (setup)
        await installMediaTools(cache, signal, (label) => {
          if (toast) toast.title = label;
        });
      const tools = paths.some((path) => needsMediaTools(path, options))
        ? await findTools(ffmpegFolder, environment.assetsPath, cache)
        : localTools(environment.assetsPath, cache);
      signal.throwIfAborted();
      const installed = createEngine(engine.wasm, tools.offer);
      const batch = await inspectFiles(
        tools,
        paths,
        signal,
        (progress) => {
          if (toast && paths.length > 1) toast.message = progress.title;
        },
        options,
      );
      signal.throwIfAborted();
      const files = batch.sources;
      for (const file of files) if (isTemporary(file.path)) file.temporary = true;
      if (
        !batch.rejected.length &&
        tools.media &&
        !files.some((file) => file.motionPath && !paths.includes(file.motionPath))
      )
        setChecked({ paths, files, engine: installed });
      const error = selectionError(batch, installed, options);
      if (error) throw new Error(error);
      const invalid = await checkSettings(files, options, installed, Boolean(job.requirements));
      signal.throwIfAborted();
      if (invalid) {
        await toast.hide();
        onInvalidSettings(invalid, files);
        return;
      }
      const results = await convertFiles(tools, installed.plan, batch, options, signal, (progress) => {
        if (!toast || signal.aborted) return;
        toast.title = files.length > 1 ? progress.title : titleText;
        toast.message = progress.detail;
      });
      if (active.current !== controller) return;

      const outputs = results.flatMap((result) => (result.output ? [result.output] : []));
      const texts = results.flatMap((result) => ("text" in result ? [result] : []));
      const skipped = results.filter((result) => result.skipped);
      const converted = convertedSources(results);
      const left = remaining(batch, results).sources;
      const failure = results.find((result) => result.error);
      const notes: string[] = [];
      if (failure) notes.push(`${basename(failure.source)} — ${failure.error}`);
      if (converted.size && !job.requirements) {
        preferences.current = learn(preferences.current, job, converted, engine.catalog, Date.now(), remembering);
        try {
          await onHistory(preferences.current);
        } catch (reason) {
          notes.push(`Settings weren't saved. ${message(reason)}`);
        }
      }
      if (active.current !== controller) return;
      let copied = false;
      const output = outputs[0]?.path ?? (skipped.length === 1 ? skipped[0].source : undefined);
      const content = texts[0]?.text ?? (output && { file: output });
      if (options.copy && content && !left.length && !signal.aborted) {
        try {
          await Clipboard.copy(content);
          copied = true;
        } catch (reason) {
          notes.push(`Copy failed. ${message(reason)}`);
        }
      }
      if (active.current !== controller) return;
      const pending = left.length ? { ...job, paths: left.map((file) => file.path) } : undefined;
      setRetry(pending);
      if (outputs.length) setLast({ job, outputs });
      if (texts.length) {
        await toast.hide();
        if (active.current !== controller) return;
        onText(texts);
        if (!pending && !notes.length && !copied) return;
      }
      const reveal = output && {
        title: process.platform === "win32" ? "Show in Explorer" : "Show in Finder",
        onAction: () => showInFinder(output),
      };
      const unchanged = `Already ${target}`;
      const title = pending
        ? `${signal.aborted ? "Cancelled" : "Conversion failed"} · ${converted.size} of ${files.length - skipped.length} converted`
        : texts.length
          ? copied
            ? "Text copied"
            : "Text extracted"
          : !outputs.length
            ? copied
              ? `Copied ${basename(output)}`
              : unchanged
            : outputs.length === 1
              ? (outputs[0].pageCount ?? 0) > 1
                ? `${copied ? "Saved and copied" : "Saved"} ${outputs[0].pageCount} pages in ${basename(output)}`
                : `${copied ? "Saved and copied" : "Saved"} ${basename(output)}`
              : `Converted ${fileCount(outputs.length)} to ${target}`;
      await showToast({
        style: pending || notes.length ? Toast.Style.Failure : Toast.Style.Success,
        title,
        message:
          notes.join(" · ") ||
          (skipped.length && (outputs.length || pending) ? `${fileCount(skipped.length)} unchanged` : undefined),
        primaryAction: pending
          ? { title: `Retry ${fileCount(left.length)}`, onAction: () => run(pending) }
          : reveal || undefined,
        secondaryAction: pending
          ? reveal || undefined
          : output && !copied && outputs.length <= 1
            ? {
                title: outputs[0]?.folder ? "Copy Folder" : "Copy File",
                onAction: () => Clipboard.copy({ file: output }),
              }
            : undefined,
      });
    } catch (reason) {
      if (active.current === controller)
        await showToast({
          style: Toast.Style.Failure,
          title: signal.aborted ? "Conversion cancelled" : message(reason),
          primaryAction:
            reason instanceof MissingTools
              ? canInstallMediaTools && !ffmpegFolder && !setup
                ? { title: "Install Media Tools and Convert", onAction: () => run(job, true) }
                : { title: "Open Extension Preferences", onAction: openExtensionPreferences }
              : undefined,
          secondaryAction:
            reason instanceof MissingTools && canInstallMediaTools && !ffmpegFolder && !setup
              ? { title: "Choose FFmpeg Folder", onAction: openExtensionPreferences }
              : undefined,
        });
    } finally {
      if (active.current === controller) {
        active.current = null;
        setBusy(false);
      } else {
        await toast?.hide();
      }
    }
  }

  return { busy, run, cancel: () => active.current?.abort(), retry, checked, last };
}
