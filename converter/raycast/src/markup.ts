import type { Element, Root } from "hast";
import { fromHtml } from "hast-util-from-html";
import { toMdast } from "hast-util-to-mdast";
import { toText } from "hast-util-to-text";
import { gfmToMarkdown } from "mdast-util-gfm";
import { toMarkdown } from "mdast-util-to-markdown";
import { micromark } from "micromark";
import { gfm, gfmHtml } from "micromark-extension-gfm";

const omit = new Set([
  "script",
  "style",
  "noscript",
  "template",
  "svg",
  "iframe",
  "object",
  "canvas",
  "audio",
  "video",
  "nav",
  "aside",
  "footer",
  "menu",
  "form",
  "button",
  "dialog",
]);
const chrome = new Set(["navigation", "banner", "contentinfo", "complementary", "toolbar", "search", "dialog"]);
const chromeName =
  /^(?:site[-_](?:header|footer|nav)|sidebar|breadcrumbs?|cookie[-_](?:banner|notice|consent)|advertisement|ads?|share[-_]buttons)$/i;

function isChrome({ tagName, properties, children }: Element, inContent: boolean) {
  if (omit.has(tagName) || chrome.has(String(properties.role).toLowerCase())) return true;
  if (chromeName.test(properties.id ?? "") || properties.className?.some((name) => chromeName.test(name))) return true;
  if (properties.hidden || properties.ariaHidden === "true") return true;
  if (/(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*hidden)\b/i.test(properties.style ?? "")) return true;
  if (tagName === "img" && !properties.alt && Number(properties.width) === 1 && Number(properties.height) === 1)
    return true;
  // An article title can be the page's only header, including in an HTML fragment.
  return (
    tagName === "header" && !inContent && !children.some((child) => child.type === "element" && child.tagName === "h1")
  );
}

// Keep relative references when the saved page doesn't supply a base URL.
// Parsing URLs here never reads the linked file or contacts the site.
function link(value: unknown, base?: URL) {
  if (typeof value !== "string" || !value.trim()) return;
  const url = URL.parse(value, base ?? "https://example.invalid/");
  if (!url || !["http:", "https:", "mailto:", "tel:"].includes(url.protocol)) return;
  return base ? url.href : value.trim();
}

function pageContent(html: string) {
  const root = fromHtml(html);
  let base: URL | undefined;
  const mains: Element[] = [];

  function clean(parent: Root | Element, content = false, linked = false) {
    parent.children = parent.children.filter((node) => {
      if (node.type !== "element") return node.type === "text";
      const { tagName, properties } = node;
      if (tagName === "base") {
        const url = URL.parse(properties.href ?? "");
        if (url && ["http:", "https:"].includes(url.protocol)) base ??= url;
        return false;
      }
      if (isChrome(node, content)) return false;

      const main = tagName === "main" || properties.role === "main";
      if (main) mains.push(node);
      if (tagName === "a" || tagName === "img") {
        const image = tagName === "img";
        const href = image
          ? (link(properties.src, base) ?? link(properties.dataSrc, base))
          : link(properties.href, base);
        // A linked thumbnail already has a destination. Use its alt text as the label.
        if (image) {
          const value = properties.alt || properties.title || (href ? "Image" : "");
          node.children = [{ type: "text", value }];
        }
        node.tagName = href && !linked ? "a" : "span";
        node.properties = { href, title: properties.title };
      }
      clean(node, content || main || tagName === "article", linked || node.tagName === "a");
      return node.tagName !== "a" || Boolean(toText(node).trim());
    });
  }

  clean(root);
  return mains.length === 1 && toText(mains[0]).trim() ? mains[0] : root;
}

/** `name` is the source file's name without its extension: the HTML page title. */
export function convertMarkup(source: string, input: "md" | "html", format: "md" | "html" | "txt", name: string) {
  const text = source.replace(/^\uFEFF/, "");
  const html = input === "md" ? micromark(text, { extensions: [gfm()], htmlExtensions: [gfmHtml()] }) : text;
  if (format === "html") {
    if (!html.trim()) throw new Error("No readable text found.");
    const title = name.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
    return `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
</head>
<body>
${html}
</body>
</html>`;
  }
  const page = pageContent(html);
  if (format === "txt") return toText(page);
  return toMarkdown(toMdast(page), { bullet: "-", extensions: [gfmToMarkdown()] });
}
