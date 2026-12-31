"""Encode both deliveries from one RGB timeline. Keep the WebP at film cadence."""
import json
from pathlib import Path
import subprocess
import sys

work = Path(sys.argv[1])
edit = json.loads(Path(sys.argv[2]).read_text(encoding="utf-8"))
fps, length = edit["fps"], edit["frames"]
pictures = work / "master"
if not all((pictures / f"{n:04d}.png").is_file() for n in range(length)):
    raise SystemExit("Render the complete timeline before encoding.")

frames = ["-framerate", str(fps), "-threads", "3", "-i", str(pictures/"%04d.png")]


def encode(*args):
    subprocess.run(["ffmpeg", "-nostdin", "-y", "-hide_banner", "-loglevel", "error", "-filter_threads", "3",
                    *args], check=True)


if "--launch" in sys.argv:
    # Let the MP4 go to black. The WebP reopens on the dim search caret.
    fade = (edit["shots"]["tail"]-4)/fps
    grade = "scale=in_range=full:out_range=tv:out_color_matrix=bt709:flags=accurate_rnd+full_chroma_int,format=yuv420p"
    encode(*frames, "-i", str(work/"mix.wav"), "-map", "0:v:0", "-map", "1:a:0", "-t", str(length/fps),
           "-vf", f"fade=t=out:st={fade}:d=0.15,"+grade,
           "-c:v", "libx264", "-threads", "6", "-preset", "slow", "-crf", "15",
           "-maxrate", "16M", "-bufsize", "24M", "-pix_fmt", "yuv420p", "-profile:v", "high", "-level:v", "4.1",
           "-colorspace", "bt709", "-color_trc", "bt709", "-color_primaries", "bt709",
           "-c:a", "aac", "-b:a", "256k", "-ar", "48000", "-ac", "2", "-movflags", "+faststart",
           "-metadata", "title=OpenCut for Raycast", str(work/"OpenCut-for-Raycast.mp4"))
    # The opening is intentionally nearly black. Supply a useful social cover.
    encode("-i", str(pictures/"1386.png"), "-frames:v", "1", "-compression_level", "9",
           str(work/"OpenCut-for-Raycast.png"))

# Let the WebP muxer assemble whole opaque pictures. libwebp_anim's lossy
# delta frames left patches of stale black in the gradual opening light.
encode(*frames, "-frames:v", str(length), "-vf", "scale=1280:720:flags=lanczos+accurate_rnd,format=bgra",
       "-c:v", "libwebp", "-quality", "79", "-compression_level", "5", "-loop", "0", str(work/"demo.webp"))
