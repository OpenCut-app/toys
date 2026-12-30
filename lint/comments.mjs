import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { ESLint } from "eslint";

const root = fileURLToPath(new URL("..", import.meta.url));

const scripts = /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/;

function cStyle({ line = "//", block = true, quotes = "\"'", verbatim = false }) {
  return (text) => {
    for (let i = 0; i < text.length; i++) {
      const char = text[i];
      if (verbatim && char === "@" && text[i + 1] === '"') {
        i += 2;
        while (i < text.length && !(text[i] === '"' && text[i + 1] !== '"')) i += text[i] === '"' ? 2 : 1;
      } else if (quotes.includes(char)) {
        for (i++; i < text.length && text[i] !== char && text[i] !== "\n"; i++) if (text[i] === "\\") i++;
      } else if (line && text.startsWith(line, i)) return i;
      else if (block && text.startsWith("/*", i)) return i;
    }
  };
}

function hashLines({ quotes }) {
  return (text) => {
    let quote = "";
    for (let i = 0; i < text.length; i++) {
      const char = text[i];
      if (quote) {
        if (char === "\\" && quote === '"') i++;
        else if (char === quote || char === "\n") quote = "";
      } else if (quotes.includes(char)) quote = char;
      else if (char === "#" && (i === 0 || /\s/.test(text[i - 1]))) {
        if (i === 0 && text[1] === "!") continue;
        return i;
      }
    }
  };
}

const markup = (text) => (text.includes("<!--") ? text.indexOf("<!--") : undefined);

const languages = [
  [/\.blood$/, cStyle({ block: false, quotes: '"' })],
  [/\.lock$/, cStyle({ block: false, quotes: '"' })],
  [/\.cs$/, cStyle({ verbatim: true })],
  [/\.css$/, cStyle({ line: "" })],
  [/\.json$/, cStyle({ quotes: '"' })],
  [/\.(html|svg|xml|md)$/, markup],
  [/\.py$/, hashLines({ quotes: "\"'" })],
  [/\.ya?ml$/, hashLines({ quotes: "\"'" })],
  [/(^|\/)\.gitignore$/, hashLines({ quotes: "" })],
  [/(^|\/)\.githooks\/|\.sh$/, hashLines({ quotes: "\"'" })],
];

const files = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard", "-z"], {
  cwd: root,
  encoding: "utf8",
})
  .split("\0")
  .filter((file) => file && existsSync(join(root, file)));

const problems = [];

for (const file of files.filter((file) => !scripts.test(file))) {
  const check = languages.find(([pattern]) => pattern.test(file))?.[1];
  if (!check) continue;
  const text = readFileSync(join(root, file), "utf8");
  const at = check(text);
  if (at !== undefined) problems.push(`${file}:${text.slice(0, at).split("\n").length}`);
}

const eslint = new ESLint({ cwd: root, overrideConfigFile: join(root, "eslint.config.mjs"), warnIgnored: false });
const results = await eslint.lintFiles(files.filter((file) => scripts.test(file)));
for (const result of results)
  for (const message of result.messages)
    problems.push(`${result.filePath.slice(root.length).replaceAll("\\", "/")}:${message.line} ${message.message}`);

if (problems.length) {
  console.error("Comments are not allowed. Say it in the code: a name, a constant, a function or a test.");
  for (const problem of problems) console.error("  " + problem);
  process.exit(1);
}
