import { Action, ActionPanel, Clipboard, Form, Icon, Keyboard, showInFinder, showToast, Toast } from "@raycast/api";
import { basename } from "node:path";
import { useState } from "react";
import { message } from "./batch.ts";
import { saveText, type ExtractedText } from "./encode.ts";

export function TextResults({ items }: { items: ExtractedText[] }) {
  const [results, setResults] = useState(items);
  const [index, setIndex] = useState(0);
  const [saving, setSaving] = useState(false);
  const current = results[index];
  const batch = results.length > 1;
  const update = (change: Partial<ExtractedText>) =>
    setResults((previous) => previous.map((item, i) => (i === index ? { ...item, ...change } : item)));

  async function save(selection: ExtractedText[]) {
    if (saving) return;
    setSaving(true);
    const saved: string[] = [];
    try {
      for (const item of selection) {
        if (!item.directory) throw new Error("Choose a folder for " + basename(item.source) + ".");
        saved.push(await saveText(item));
      }
      await showToast({
        style: Toast.Style.Success,
        title: saved.length === 1 ? `Saved ${basename(saved[0])}` : `Saved ${saved.length} text files`,
        primaryAction: {
          title: process.platform === "win32" ? "Show in Explorer" : "Show in Finder",
          onAction: () => showInFinder(saved[0]),
        },
        secondaryAction:
          saved.length === 1 ? { title: "Copy File", onAction: () => Clipboard.copy({ file: saved[0] }) } : undefined,
      });
    } catch (reason) {
      await showToast({
        style: Toast.Style.Failure,
        title: saved.length ? `Saved ${saved.length} of ${selection.length} files` : "Couldn’t save text",
        message: message(reason),
      });
    } finally {
      setSaving(false);
    }
  }

  return (
    <Form
      navigationTitle={`Text · ${basename(current.source)}`}
      isLoading={saving}
      actions={
        <ActionPanel>
          <Action.CopyToClipboard title="Copy Text" content={current.text} shortcut={Keyboard.Shortcut.Common.Copy} />
          <Action
            title="Save as Text File"
            icon={Icon.SaveDocument}
            shortcut={Keyboard.Shortcut.Common.Save}
            onAction={() => save([current])}
          />
          <Action.Paste title="Paste Text in Active App" content={current.text} />
          {batch && (
            <Action.CopyToClipboard title="Copy All Text" content={results.map((item) => item.text).join("\n\n")} />
          )}
          {batch && <Action title="Save All as Text Files" icon={Icon.SaveDocument} onAction={() => save(results)} />}
        </ActionPanel>
      }
    >
      {batch && (
        <Form.Dropdown
          id="source"
          title="File"
          value={String(index)}
          onChange={(value) => setIndex(Number(value))}
          storeValue={false}
        >
          {results.map(({ source }, i) => (
            <Form.Dropdown.Item
              key={source}
              value={String(i)}
              title={`${i + 1}. ${basename(source)}`}
              icon={{ fileIcon: source }}
            />
          ))}
        </Form.Dropdown>
      )}
      <Form.TextArea
        id="text"
        title="Text"
        value={current.text}
        storeValue={false}
        enableMarkdown={false}
        onChange={(text) => update({ text })}
      />
      <Form.FilePicker
        id="destination"
        title="Save to"
        canChooseFiles={false}
        canChooseDirectories
        allowMultipleSelection={false}
        storeValue={false}
        value={current.directory ? [current.directory] : []}
        onChange={([directory]) => update({ directory: directory ?? "" })}
      />
    </Form>
  );
}
