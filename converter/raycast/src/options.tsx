import { Action, ActionPanel, Form, Icon, Keyboard, showToast, Toast, useNavigation } from "@raycast/api";
import { useState } from "react";
import { message } from "./batch.ts";
import {
  encodingFor,
  formatTitle,
  outputCount,
  parseHeight,
  parseLimit,
  type Conversion,
  type Source,
} from "./formats.ts";
import { withLimits, type Requirements } from "./requirements.ts";
import type { Planner } from "./plan.ts";

export function Options({
  count,
  temporaryCount,
  files,
  initial,
  requirements,
  planner,
  onConvert,
  onApply,
}: {
  count: number;
  temporaryCount: number;
  files?: Source[];
  planner: Planner;
  initial: Conversion;
  requirements?: Requirements;
  onConvert: (options: Conversion) => void;
  onApply: (options: Conversion) => void;
}) {
  const { pop } = useNavigation();
  const { format } = initial;
  const outputs = outputCount(format, count);
  const hasOriginalFolder = temporaryCount < outputs;
  const [encoding, setEncoding] = useState(
    format.encodings.find((e) => e.codec === initial.encoding)?.codec ?? format.encodings[0].codec,
  );
  const selected = encodingFor({ format, encoding });
  const [quality, setQuality] = useState(initial.quality);
  const [height, setHeight] = useState(initial.height ? String(initial.height) : "");
  const [limit, setLimit] = useState(initial.maxBytes ? `${initial.maxBytes / 1e6} MB` : "");
  const [location, setLocation] = useState(initial.location);
  const [folder, setFolder] = useState(initial.folder ? [initial.folder] : []);
  let error: string | undefined;
  let settings: Conversion | undefined;
  let field: "height" | "size" | "folder" | undefined;
  try {
    field = "height";
    const maxHeight = height.trim() ? parseHeight(height) : undefined;
    field = "size";
    const maxBytes = selected.size_limit && !requirements?.maxBytes && limit.trim() ? parseLimit(limit) : undefined;
    settings = withLimits(
      {
        format,
        suffix: initial.suffix,
        encoding: format.setting ? encoding : initial.encoding,
        quality,
        reencode: initial.reencode || (!selected.fixed_quality && quality !== initial.quality),
        location,
        folder: location === "custom" ? folder[0] : undefined,
        height: maxHeight,
        maxBytes,
      },
      requirements,
    );
    field = "folder";
    if (location === "custom" && !settings.folder)
      throw new Error(
        initial.location === "custom" && !initial.folder
          ? "The saved folder is unavailable. Choose a new one."
          : "Choose a folder for the converted files.",
      );
    field = undefined;
    if (files && (settings.height || settings.maxBytes)) {
      for (const file of files) planner(file, settings);
    }
  } catch (reason) {
    error = message(reason);
    if (!field) field = selected.size_limit && limit.trim() ? "size" : "height";
  }

  function submit(mode: "convert" | "apply" | "copy") {
    if (!settings || error) {
      void showToast({ style: Toast.Style.Failure, title: error ?? "Check settings" });
      return;
    }
    pop();
    if (mode === "apply") onApply(settings);
    else onConvert({ ...settings, copy: mode === "copy" });
  }

  return (
    <Form
      navigationTitle={`Convert to ${formatTitle(initial)}`}
      actions={
        <ActionPanel>
          <Action.SubmitForm title="Convert" icon={Icon.Check} onSubmit={() => submit("convert")} />
          {outputs === 1 && (
            <Action.SubmitForm
              title="Convert and Copy"
              icon={Icon.Clipboard}
              shortcut={Keyboard.Shortcut.Common.Copy}
              onSubmit={() => submit("copy")}
            />
          )}
          <Action.SubmitForm title="Apply Settings" icon={Icon.Check} onSubmit={() => submit("apply")} />
        </ActionPanel>
      }
    >
      <Form.Description
        title="Output"
        text={outputs < count ? "One PDF in selection order" : `${outputs} × ${formatTitle(initial)}`}
      />
      {requirements && <Form.Description title="Upload" text={requirements.description} />}
      {format.setting && (
        <Form.Dropdown id="encoding" title={format.setting} value={encoding} onChange={setEncoding}>
          {format.encodings.map((item) => (
            <Form.Dropdown.Item key={item.codec} value={item.codec} title={item.label} />
          ))}
        </Form.Dropdown>
      )}
      {!selected.fixed_quality && (
        <Form.Dropdown id="quality" title="Quality" value={String(quality)} onChange={(v) => setQuality(Number(v))}>
          <Form.Dropdown.Item value="60" title="Smaller File" />
          <Form.Dropdown.Item value="82" title="Balanced" />
          <Form.Dropdown.Item value="95" title="High Quality" />
        </Form.Dropdown>
      )}
      {!requirements?.height && (format.kind === "video" || format.kind === "image") && (
        <Form.TextField
          id="height"
          title="Max height"
          placeholder="Original height, e.g. 1080p"
          error={field === "height" ? error : undefined}
          value={height}
          onChange={setHeight}
        />
      )}
      {selected.size_limit && !requirements?.maxBytes && (
        <Form.TextField
          id="size"
          title="Limit per file"
          placeholder="No limit, e.g. 10 MB"
          error={field === "size" ? error : undefined}
          value={limit}
          onChange={setLimit}
        />
      )}
      <Form.Dropdown
        id="destination"
        title="Save to"
        value={!hasOriginalFolder && location === "source" ? "downloads" : location}
        onChange={(v) => setLocation(v as Conversion["location"])}
      >
        {hasOriginalFolder && (
          <Form.Dropdown.Item
            value="source"
            title={temporaryCount ? "Original Folder (Downloads for Screenshots)" : "Original Folder"}
            icon={Icon.Folder}
          />
        )}
        <Form.Dropdown.Item value="downloads" title="Downloads" icon={Icon.Download} />
        <Form.Dropdown.Item value="custom" title="Choose Folder…" icon={Icon.HardDrive} />
      </Form.Dropdown>
      {location === "custom" && (
        <Form.FilePicker
          id="folder"
          title="Folder"
          error={field === "folder" ? error : undefined}
          value={folder}
          onChange={setFolder}
          canChooseFiles={false}
          canChooseDirectories
          allowMultipleSelection={false}
        />
      )}
    </Form>
  );
}
