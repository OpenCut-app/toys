import {
  Action,
  ActionPanel,
  environment,
  Form,
  getFrontmostApplication,
  getPreferenceValues,
  getSelectedFinderItems,
  Icon,
  List,
  LocalStorage,
  type LaunchProps,
  openExtensionPreferences,
} from "@raycast/api";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { useEffect, useState } from "react";
import { message, uniquePaths } from "./batch.ts";
import { ConvertForm, warnUnsupported } from "./choices.tsx";
import { readHistory } from "./formats.ts";
import { createEngine } from "./plan.ts";
import { eligibleFiles, explorerSelection, selectedFiles } from "./selection.ts";

const HISTORY = "format-preferences";

async function start(signal: AbortSignal) {
  const { ffmpegFolder } = getPreferenceValues<Preferences>();
  const [paths, module, stored] = await Promise.all([
    selectedFiles(
      getSelectedFinderItems,
      process.platform === "win32" ? () => explorerSelection(environment.assetsPath, signal) : undefined,
      getFrontmostApplication,
    ),
    readFile(join(environment.assetsPath, "convert.wasm")).then((data) => WebAssembly.compile(data)),
    LocalStorage.getItem<string>(HISTORY).catch(() => undefined),
  ]);
  const engine = createEngine(module);
  const { accepted, ignored } = eligibleFiles(uniquePaths(paths));
  return { paths: accepted, ignored, ffmpegFolder, engine, history: readHistory(stored, engine.catalog) };
}

export default function ConvertFiles({ arguments: args }: LaunchProps<{ arguments: Arguments.ConvertFiles }>) {
  const [app, setApp] = useState<Awaited<ReturnType<typeof start>>>();
  const [error, setError] = useState<Error>();

  useEffect(() => {
    const controller = new AbortController();
    start(controller.signal).then(
      (app) => {
        if (!controller.signal.aborted) {
          if (app.ignored.length) warnUnsupported(app.ignored);
          setApp(app);
        }
      },
      (reason) => {
        if (!controller.signal.aborted) setError(reason instanceof Error ? reason : new Error(message(reason)));
      },
    );
    return () => controller.abort();
  }, []);

  if (error)
    return (
      <List>
        <List.EmptyView
          icon={Icon.Warning}
          title="Cannot start conversion"
          description={error.message}
          actions={
            <ActionPanel>
              <Action title="Open Extension Preferences" icon={Icon.Gear} onAction={openExtensionPreferences} />
            </ActionPanel>
          }
        />
      </List>
    );
  if (!app) return <Form isLoading navigationTitle="Convert Files" />;

  return (
    <ConvertForm
      {...app}
      target={args?.target?.trim()}
      onHistory={async (history) => {
        setApp((previous) => previous && { ...previous, history });
        await LocalStorage.setItem(HISTORY, JSON.stringify(history));
      }}
    />
  );
}
