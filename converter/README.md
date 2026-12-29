# OpenCut for Raycast

A Raycast extension (Windows and macOS) that converts almost any file to another format, locally.

## Boundary

Blood decides, TypeScript executes. The format catalog, compatibility checks and conversion plans live in the Blood package at `engine`, compiled to `raycast/assets/convert.wasm` and called through `host/engine.ts`. New decision logic goes in Blood, not TypeScript.

Plans are in media terms (a container, codecs, sizes, rates), never a tool's arguments. A media backend from [OpenCut core](https://github.com/OpenCut-app/core) runs them and reports what it can read and write; the catalog only offers what the backend and the host's own converters report. Each host chooses its backend once: `raycast/src/backend.ts` chooses FFmpeg, `web/src/backend.ts` chooses Mediabunny. TypeScript owns each host's UI, file I/O, and its own converters (PDFium, Tesseract, transcribe.cpp, three.js; on the web, browser builds of the same libraries in `web/src/operations`, without archives and transcription).

## Commands

Check out OpenCut core next to this repository (`core` beside `toys`) at the commit pinned in `engine/package.blood`: the extension imports its media backend from there. Run from `converter/raycast`. Use npm, not Bun: Raycast needs npm's launcher in `node_modules/.bin`.

```sh
npm ci
npm run engine     # fetch core and rebuild assets/convert.wasm (needs the Blood SDK pinned in ../workspace.blood and wasm-ld)
npm test           # needs a full FFmpeg build (libwebp, libx264, AAC, libmp3lame)
npm run build      # dist/OpenCut.rayext
npm run typecheck  # after a first build has generated raycast-env.d.ts
npm run lint
```

- `assets/convert.wasm` and `dist/` are generated and git-ignored.
- With the Blood SDK in WSL, run `npm run engine` there and the Raycast CLI on Windows.
- Default tests never download the speech model. Set `OPENCUT_SPEECH_CACHE` (folder with the verified GGUF) and `OPENCUT_TEST_RECORDING` (an English recording) to include a real transcription test; optionally `OPENCUT_MEDIA_TOOLS` and `OPENCUT_EXPECTED_TEXT`.

## Web

`web` is the same converter as a static site: everything runs in the visitor's browser, and files are never uploaded. It uses the same `convert.wasm` and core checkout as the extension. Run from `converter/web`.

```sh
npm ci
npm run engine     # build public/convert.wasm (or copy ../raycast/assets/convert.wasm into public/)
npm run dev        # local dev server
npm run build      # static site in dist/, deployable under any path
npm run typecheck
npm test           # needs Chrome or Playwright's Chromium; skips the browser tests without one
```

## Runtime facts

- Nothing a user converts leaves the machine. The only network use is downloading FFmpeg (offered when missing) and the English speech model (731 MB, on first transcription), both verified against pinned sizes and SHA-256 hashes in `src/downloads.ts`.
