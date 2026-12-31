import { basename, extname } from "node:path";
import type { Format, Kind } from "./formats.ts";

// Blood describes output suffixes. These are additional input hints.
const rawPhotos = ["dng", "cr2", "cr3", "nef", "arw", "raf", "rw2", "orf", "pef", "srw", "nrw", "rwl"];
const otherExtensions: Record<Kind, string[]> = {
  image: [
    ...rawPhotos,
    "icns",
    "dds",
    "cur",
    "pnm",
    "xpm",
    "ras",
    "jng",
    "fits",
    "eps",
    "epsi",
    "jxr",
    "psb",
    "j2k",
    "svgz",
    "heif",
    "avifs",
    "heifs",
    "heics",
  ],
  audio: ["aax", "aifc", "amrwb", "ape", "mpa", "m4p", "mid", "midi", "mpc", "ra", "spx", "weba", "bwf", "dsf", "dff"],
  video: [
    "m2v",
    "mpv",
    "m2t",
    "mpegts",
    "h264",
    "h265",
    "hevc",
    "av1",
    "avc",
    "mjpeg",
    "mjpg",
    "mod",
    "tod",
    "mxf",
    "dv",
    "rmvb",
    "rm",
    "ogm",
    "m4s",
    "divx",
    "xvid",
    "3gpp",
    "3gpp2",
  ],
  document: [],
  markup: [],
  archive: ["rar", "7z", "tar", "tgz", "tbz", "tbz2", "txz", "tzst"],
  model: ["gltf", "usd", "usda", "usdc"],
  subtitle: ["sami", "smi", "sbv", "mpl2", "sub", "aqt", "jss", "scc", "ssa"],
};

export const cues = [
  "recording",
  "soundtrack",
  "silent",
  "voice",
  "camera",
  "screenshot",
  "icon",
  "graphic",
  "scan",
  "animation",
  "live",
  "pasted",
  "plain",
] as const;
export interface Hint {
  family: Kind | "file";
  from: string;
  cue: (typeof cues)[number];
}
export type Family = Hint["family"] | "animation" | "live";

function cueFor(name: string, family: Hint["family"], from: string): Hint["cue"] {
  if (family === "video") {
    if (
      /\b(?:official audio|lyric[s]? video|soundtrack|podcast|music video|instrumental|audio only|voice memo|voice note|audiobook|interview)\b/i.test(
        name,
      )
    )
      return "soundtrack";
    if (
      /(?:screen ?(?:record|capture)|screencast|enregistrement (?:de l['’])?[ée]cran|bildschirmaufnahme|grabaci[oó]n de pantalla)/i.test(
        name,
      )
    )
      return "recording";
    if (/\b(?:silent|muted|no ?(?:sound|audio)|without (?:sound|audio))\b/i.test(name)) return "silent";
  }
  if (family === "image") {
    if (["webp", "avif", "png"].includes(from) && /\b(?:animated|animation|loop)\b/i.test(name)) return "animation";
    if (/\b(?:icon|favicon|app ?icon)\b/i.test(name)) return "icon";
    if (/(?:screen ?shot|capture d['’][ée]cran|bildschirmfoto|captura de pantalla)/i.test(name)) return "screenshot";
    if (/\b(?:scan|scanned|receipt|invoice|document|facture)(?:\d|\b)/i.test(name)) return "scan";
    if (/\b(?:logo|transparent|sticker|sprite|diagram|wireframe|illustration|cutout)\b/i.test(name)) return "graphic";
    if (/\b(?:photo|portrait|headshot|selfie|photograph)(?:\d|\b)/i.test(name)) return "camera";
  }
  if (family === "audio" && /\b(?:voice|voicemail|memo|dictaphone|enregistrement)\b/i.test(name)) return "voice";
  if ((family === "image" || family === "video") && /^(?:IMG|VID|DSC|PXL|GOPR|DJI|MVI) ?\d/i.test(name))
    return "camera";
  return "plain";
}

// The local probe also needs to select the reader without loading the engine.
const markupReaders = new Map<string, "html" | "md">([
  [".htm", "html"],
  [".html", "html"],
  [".md", "md"],
]);

// A pasted image is a clipboard bitmap, not a file anyone named. Where an
// input came from is part of its hint, so it is ranked and learned apart.
export function hintFor(path: string, catalog: Format[], pasted = false): Hint {
  const suffix = extname(path);
  const reader = markupReaders.get(suffix.toLowerCase());
  if (reader) return { family: "markup", from: reader, cue: "plain" };
  const ext = /\.tar\.(?:gz|bz2|xz|zst)$/i.test(path) ? "tar" : suffix.slice(1).toLowerCase();
  const match = catalog.find((fmt) => fmt.id === ext || fmt.suffixes.some((s) => s.name === ext));
  const family =
    ext === "pdf"
      ? "document"
      : match?.kind === "document"
        ? "file"
        : (match?.kind ??
          (Object.keys(otherExtensions) as Kind[]).find((key) => otherExtensions[key].includes(ext)) ??
          "file");
  const equivalent = match?.suffixes.some((s) => s.name === ext && s.equivalent);
  const from = match && equivalent ? match.id : family === "file" && !match ? "" : ext;
  const name = basename(path, suffix).replace(/[_.-]+/g, " ");
  return { family, from, cue: pasted && family === "image" ? "pasted" : cueFor(name, family, from) };
}

// A GIF and a photo have different likely destinations even though both
// are images to the encoder. No media file is opened to build the menu.
export function groupFor(hint: Hint): Family {
  if (hint.cue === "live") return "live";
  return hint.cue === "animation" || ["gif", "apng", "avifs", "heifs", "heics"].includes(hint.from)
    ? "animation"
    : hint.family;
}

// Rough order of likely destinations, from everyday sharing to specialist
// formats. These are preferences, never a filter on Blood's available outputs.
const pictures =
  "webp jpg png pdf avif svg gif ico tiff heic bmp psd jxl apng jp2 tga exr hdr ppm qoi dpx pgm pbm pam jls pcx pfm sgi xbm";
const movies = "mp4 mov webm mkv avi asf mpeg 3gp ts m2ts flv ogv vob 3g2 f4v";
const sounds = "mp3 wav m4a flac aac ogg opus aiff wma amr ac3 eac3 caf mp2 wv mka au dts w64 tta";
const captions = "srt vtt ass ttml lrc";
const models = "glb obj stl fbx usdz";
const common: Record<Family, string> = {
  markup: "md html txt",
  document: "docx jpg png txt tiff webp svg bmp psd mp4 mov webm mkv " + pictures,
  live: "mp4 gif webm webp avif apng mkv",
  archive: "zip",
  model: models,
  image: "webp jpg png pdf txt avif svg gif ico tiff heic bmp psd mp4 jxl apng jp2 mov webm mkv " + pictures,
  animation: "mp4 webm webp gif mov apng avif mkv png jpg avi txt " + movies + " " + pictures + " " + sounds,
  video:
    "mp4 mp3 gif webm mov mkv wav m4a txt avi webp jpg png flac aac ogg opus avif apng asf mpeg aiff tiff bmp pdf " +
    movies +
    " " +
    sounds +
    " " +
    pictures,
  audio: "mp3 wav m4a flac txt aac ogg opus aiff mp4 wma mov webm mkv " + sounds,
  subtitle: captions,
  file:
    "mp4 jpg mp3 png webp wav gif pdf mov webm m4a " +
    [pictures, movies, sounds, captions, models, "txt docx md html zip"].join(" "),
};

const photo = "jpg png webp pdf heic avif tiff bmp psd";
const graphic = "png jpg webp svg pdf ico gif avif psd";
const photoSources = new Set([...rawPhotos, "heic", "heif", "avif", "jfif", "tiff", "jp2", "j2k", "jxl", "jls"]);

function imageChoices(inputs: Hint[]) {
  const all = (cue: Hint["cue"]) => inputs.every((i) => i.cue === cue);
  const has = (id: string) => inputs.some((i) => i.from === id);
  // Someone pasting a screenshot most likely wants the text in it.
  if (all("pasted")) return "txt jpg webp pdf png svg";
  if (!has("pdf") && all("scan")) return "pdf txt jpg png tiff webp";
  if (all("icon"))
    return inputs.every((i) => i.from === "jpg" || i.from === "png") ? "ico png svg webp jpg" : "png ico svg webp jpg";
  if (all("screenshot")) return has("png") ? "webp jpg txt pdf png svg" : "png jpg txt pdf webp";
  if (inputs.every((i) => i.cue === "graphic" || i.cue === "screenshot"))
    return inputs.every((i) => i.from === "png") ? "webp jpg pdf svg ico avif" : graphic;
  if (has("pdf")) return "jpg png tiff webp svg bmp psd";
  if (inputs.every((i) => i.from === "jpg" || i.from === "png")) {
    if (all("camera") && !has("jpg")) return photo;
    if (has("png") && has("jpg")) return "webp jpg png pdf avif gif tiff";
    return !has("jpg") ? "webp jpg svg ico pdf avif gif bmp tiff" : "webp png pdf jpg avif heic svg tiff bmp";
  }
  if (inputs.every((i) => i.from === "jpg" || photoSources.has(i.from) || i.cue === "camera")) return photo;
  if (has("png") && inputs.every((i) => i.from === "png" || photoSources.has(i.from))) return photo;
  if (inputs.every((i) => i.from === "webp")) return "png jpg gif pdf avif ico svg bmp tiff";
  if (has("svg") || has("svgz")) return "png pdf jpg webp ico psd tiff";
  if (has("psd")) return "png jpg pdf tiff webp svg bmp";
  if (has("ico")) return "png svg jpg webp bmp";
  if (inputs.every((i) => ["exr", "hdr", "dpx", "pfm"].includes(i.from))) return "png tiff jpg exr hdr dpx psd";
  return graphic;
}

function priorities(inputs: Hint[], family: Family) {
  const all = (...formats: string[]) => inputs.every((i) => formats.includes(i.from));
  switch (family) {
    case "image":
      return imageChoices(inputs);
    case "model":
      if (all("glb", "gltf")) return "usdz obj fbx stl glb";
      if (all("stl")) return "obj glb fbx usdz";
      if (all("fbx")) return "glb obj usdz stl";
      if (all("obj")) return "glb stl fbx usdz";
      return models;
    case "live":
    case "archive":
    case "markup":
    case "document":
      return common[family];
    case "animation":
      return "mp4 webm webp gif mov apng avif mkv png jpg";
    case "video": {
      if (inputs.every((i) => i.cue === "soundtrack")) return "mp3 txt wav m4a flac aac ogg opus mp4 gif webm mov";
      if (inputs.every((i) => i.cue === "recording")) return "gif mp4 webm webp mov mkv mp3 png jpg apng";
      if (inputs.some((i) => i.cue === "silent"))
        return "mp4 gif webm mov webp mkv avi jpg png avif apng " + movies + " " + pictures;
      if (all("mp4")) return "mp3 gif webm mov wav m4a mkv avi webp jpg png";
      if (all("webm")) return "mp4 gif mp3 mov webp mkv wav avi";
      if (all("mov", "m4v")) return "mp4 gif mp3 webm avi mkv wav";
      if (all("mkv", "avi", "asf", "wmv")) return "mp4 webm avi mov mp3 mkv gif wav";
      if (all("ts", "m2ts", "vob", "mpeg")) return "mp4 mkv mov avi mpeg mp3 webm";
      return common.video;
    }
    case "audio": {
      if (all("ape", "wv", "tta", "dsf", "dff")) return "flac wav mp3 aiff m4a";
      if (all("aiff", "aifc", "caf", "w64", "bwf")) return "wav mp3 flac aiff m4a";
      if (inputs.every((i) => i.cue === "voice")) return "mp3 txt wav m4a aac opus ogg flac";
      if (all("wav")) return "mp3 flac m4a ogg aac aiff opus";
      if (all("mp3")) return "wav m4a flac ogg aac opus mp4 aiff";
      if (all("flac")) return "mp3 wav m4a aiff ogg aac";
      if (all("m4a", "aac", "m4b", "m4r")) return "mp3 wav aac m4a flac ogg opus";
      if (all("ogg", "opus", "oga")) return "mp3 wav m4a ogg opus flac aac";
      return common.audio;
    }
    case "subtitle":
      return all("lrc") ? "srt vtt ttml ass" : captions;
    case "file":
      return common.file;
  }
}

// A mixed batch can converge on a format some files already have. Only move
// a format to the end if the entire selection already matches it.
export function defaultsFor(inputs: Hint[]) {
  const known = inputs.filter((input) => input.family !== "file");
  const hints = known.length ? known : inputs;
  const families = new Set(hints.map(groupFor));
  const family = families.size === 1 ? groupFor(hints[0]) : "file";
  const same = hints.every((i) => i.from === hints[0].from) && hints[0].from;
  let first = priorities(hints, family);
  // Favor a destination that preserves what the files have in common.
  // A movie plus a song generally wants audio, a movie plus a photo needs visuals.
  if (families.size > 1) {
    if (families.size === 2 && families.has("audio") && families.has("video") && !hints.some((i) => i.cue === "silent"))
      first = common.audio;
    else if (families.size === 2 && families.has("image") && families.has("document"))
      first = "jpg png pdf webp txt tiff";
    else if (families.size === 2 && families.has("image") && families.has("animation"))
      first = "webp gif mp4 png jpg apng";
    else first = "mp4 gif webm mov webp mkv jpg png pdf txt";
  }
  const order = new Set((first + " " + common[family]).split(" "));
  if (same && order.delete(same)) order.add(same);
  return { family, order: [...order], same };
}
