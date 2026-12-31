"""Audit the delivered containers, including the decoded WebP clock and loop seam."""
import json
from pathlib import Path
import struct
import subprocess
import sys

import numpy as np
from PIL import Image

root = Path(sys.argv[1])
edit = json.loads(Path(sys.argv[2]).read_text(encoding="utf-8"))
seconds = edit["frames"] / edit["fps"]


def ffprobe(path):
    result = subprocess.run(["ffprobe", "-v", "error", "-print_format", "json",
                             "-show_streams", "-show_format", str(path)], check=True, capture_output=True)
    return json.loads(result.stdout)


def tiles(image):
    """Compare local light levels at the two resolutions without resizing the artwork."""
    data = np.asarray(image)[:, :, :3]
    h, w, _ = data.shape
    return data.reshape(90, h//90, 160, w//160, 3).mean(axis=(1, 3))


def webp(path):
    with Image.open(path) as a:
        assert a.format == "WEBP" and a.is_animated and a.info["loop"] == 0
        assert a.size == (1280, 720)
        elapsed = 0
        steps = []
        errors = []
        first, prev = None, None
        for i in range(a.n_frames):
            a.seek(i)
            a.load()
            assert a.info["duration"] > 0 and a.info["timestamp"] == elapsed
            elapsed += a.info["duration"]
            assert abs(elapsed - (i+1)*1000/edit["fps"]) < 2, (i, elapsed)
            # Compare the first frame of every half-second with the original.
            # Uniformly dark areas are vulnerable to stale, transparent blocks.
            if i % (edit["fps"]//2) == 0:
                with Image.open(root/"master"/f"{i:04d}.png") as original:
                    error = np.abs(tiles(a)-tiles(original))
                assert error.mean() < 2.5 and np.percentile(error, 99.9) < 18, (i, error.mean())
                errors.append(error.mean())
            rgb = np.asarray(a)[::9, ::9, :3].astype(np.int16)
            if first is None:
                first = rgb
            else:
                steps.append(float(np.abs(rgb-prev).mean()))
            prev = rgb
        assert abs(elapsed - seconds*1000) <= 2, elapsed
        assert a.n_frames == edit["frames"], a.n_frames
        seam = np.abs(prev-first).mean()
        assert seam < 2, f"Loop seam difference {seam}"
        assert np.median(steps) > .35, "Insufficient motion"
        size = path.stat().st_size/1024**2
        print(f"WebP  {a.width}x{a.height} · {a.n_frames} frames · {elapsed} ms · {size:.2f} MiB · loop difference {seam:.3f}")
        print(f"Checked {len(errors)} reference frames · worst average tile difference {max(errors):.2f}/255")


def movie(path):
    data = ffprobe(path)
    v, a = data["streams"]
    assert v["codec_name"] == "h264" and v["pix_fmt"] == "yuv420p"
    assert (v["width"], v["height"]) == (1920, 1080) and v["color_space"] == "bt709"
    assert v["avg_frame_rate"] == str(edit["fps"]) + "/1"
    assert int(v["nb_frames"]) == edit["frames"]
    assert a["codec_name"] == "aac" and int(a["sample_rate"]) == 48000 and a["channels"] == 2
    for stream in (v, a):
        assert abs(float(stream["duration"])-seconds) < .024
        assert abs(float(stream["start_time"])) < .024
    # Ensure range requests aren't needed to find the movie index.
    with path.open("rb") as file:
        while True:
            size, kind = struct.unpack(">I4s", file.read(8))
            if kind == b"moov":
                break
            assert size >= 8 and kind != b"mdat"
            file.seek(size-8, 1)
    # This traverses both elementary streams, including their final packets.
    result = subprocess.run(["ffmpeg", "-nostdin", "-xerror", "-hide_banner", "-nostats", "-threads", "3",
                             "-i", str(path), "-af", "loudnorm=I=-16:TP=-1.5:print_format=json",
                             "-f", "null", "-"], check=True, text=True, capture_output=True).stderr
    report = json.JSONDecoder().raw_decode(result[result.rindex("{"):])[0]
    assert -18 < float(report["input_i"]) < -14
    assert float(report["input_tp"]) <= -.85
    print(f"MP4   {v['nb_frames']} frames · {v['duration']} s · {int(data['format']['size'])/1024**2:.2f} MiB · "
          f"{report['input_i']} LUFS · {report['input_tp']} dBTP")
    subs = path.with_suffix(".srt")
    assert len(subs.read_text(encoding="utf-8").strip().split("\n\n")) == len(edit["voice"])
    assert ffprobe(subs)["streams"][0]["codec_name"] == "subrip"
    with Image.open(path.with_suffix(".png")) as cover:
        assert cover.size == (1920, 1080)
        cover.verify()


webp(root/"demo.webp")
if "--launch" in sys.argv:
    movie(root/"OpenCut-for-Raycast.mp4")
