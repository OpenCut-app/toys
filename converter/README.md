# File converter

Converts almost any file into another format, on your own machine. Nothing is uploaded.

It runs in two places:

- **Raycast** (Windows and macOS): select files, open Converter, pick a format.
- **The browser:** drop files on the page, pick a format, download.

## Run it

Needs [Blood](https://github.com/anomalyco/blood) and [core](https://github.com/OpenCut-app/core) cloned next to this repository.

```sh
(cd raycast && npm ci && npm run engine && npm run dev)
(cd web && npm ci && npm run engine && npm run dev)
```

## License

[MIT](../LICENSE)
