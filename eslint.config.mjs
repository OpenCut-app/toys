import parser from "@typescript-eslint/parser";
import { noComments } from "./lint/no-comments.mjs";

export default [
  { ignores: ["**/node_modules/", "**/dist/", "**/.blood/", "converter/raycast/assets/", "**/raycast-env.d.ts"] },
  { files: ["**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}"], languageOptions: { parser }, ...noComments },
];
