# OpenCut for Raycast

A Raycast extension (Windows and macOS) that converts almost any file to another format, locally.

## Boundary

Blood decides, TypeScript executes. The format catalog, compatibility checks and conversion plans live in the Blood package at `engine`, compiled to `raycast/assets/convert.wasm` and called through `raycast/src/plan.ts`. TypeScript owns the Raycast UI, file and process I/O, and the native libraries (FFmpeg/ffprobe, PDFium, Tesseract, transcribe.cpp, three.js). New decision logic goes in Blood, not TypeScript.

## Commands

Run from `converter/raycast`. Use npm, not Bun: Raycast needs npm's launcher in `node_modules/.bin`.

```sh
npm ci
npm run engine     # rebuild assets/convert.wasm after changing Blood sources (needs the Blood SDK pinned in ../workspace.blood and wasm-ld)
npm test           # needs a full FFmpeg build (libwebp, libx264, AAC, libmp3lame)
npm run build      # dist/OpenCut.rayext
npm run typecheck  # after a first build has generated raycast-env.d.ts
npm run lint
```

- `assets/convert.wasm` and `dist/` are generated and git-ignored.
- With the Blood SDK in WSL, run `npm run engine` there and the Raycast CLI on Windows.
- Default tests never download the speech model. Set `OPENCUT_SPEECH_CACHE` (folder with the verified GGUF) and `OPENCUT_TEST_RECORDING` (an English recording) to include a real transcription test; optionally `OPENCUT_MEDIA_TOOLS` and `OPENCUT_EXPECTED_TEXT`.

## Runtime facts

- Nothing a user converts leaves the machine. The only network use is downloading FFmpeg (offered when missing) and the English speech model (731 MB, on first transcription), both verified against pinned sizes and SHA-256 hashes in `src/downloads.ts`.
