"""Build the stereo master and sidecar captions against the same edit as the camera.
All audio events come from the local recordings in sound/.
"""
import json
import math
from pathlib import Path
import subprocess
import sys

import numpy as np
from scipy import ndimage, signal
from scipy.io import wavfile

HERE = Path(__file__).resolve().parent
WORK = Path(sys.argv[1])
CUT = json.loads((HERE / "cut.json").read_text(encoding="utf-8"))
FPS = CUT["fps"]
HZ = 48000
N = CUT["frames"]*HZ//FPS
rng = np.random.default_rng(3740)


def load(name):
    hz, samples = wavfile.read(HERE/"sound"/(name+".wav"))
    assert hz == HZ and samples.shape[1] == 2 and samples.dtype == np.int16
    return samples.astype("f")/32768


def filt(x, hz, kind="lowpass", order=2):
    sos = signal.butter(order, hz, btype=kind, fs=HZ, output="sos")
    return signal.sosfilt(sos, x, axis=0).astype("f")


def power(db):
    return 10**(db*.05)


def window(x, attack, release):
    y = x.copy()
    for end, length in [(False, attack), (True, release)]:
        n = min(len(x), max(round(length*HZ), 1))
        value = (.5-.5*np.cos(np.linspace(0, math.pi, n))).reshape((n,)+(1,)*(y.ndim-1))
        if end:
            y[-n:] *= value[::-1]
        else:
            y[:n] *= value
    return y


def insert(bus, seconds, samples):
    n = round(seconds*HZ)
    bus[max(0, n):min(N, n+len(samples))] += samples[max(0, -n):min(len(samples), N-n)]


def room(x, length, start, cutoff, level):
    # A short diffuse return plus three discrete early wall reflections.
    length = round(HZ*length)
    t = np.arange(length)/HZ
    out = np.zeros_like(x)
    for i, initial in enumerate((.019, .027)):
        ir = filt(rng.normal(size=length), cutoff)
        ir[t < start] = 0
        ir *= np.exp(-6.3*t/t[-1])
        ir /= np.linalg.norm(ir)
        for offset, strength in ((initial, .72), (initial*1.74, -.51), (initial*2.7, .32)):
            ir[int(offset*HZ)] += strength
        out[:, i] = signal.oaconvolve(x[:, i], ir, mode="full")[:len(x)]
    return out*level


def timecode(t):
    m, ms = divmod(round(t*1000), 60000)
    s, ms = divmod(ms, 1000)
    return f"00:{m:02d}:{s:02d},{ms:03d}"


voice = load("voice").mean(axis=1)
fx = load("fx")
air = load("air")
bed = load("score")[:N]
assert len(bed) == N
dialogue = np.zeros_like(bed)
space = np.zeros_like(bed)
effects = np.zeros_like(bed)
duck = np.zeros(N, "f")
subs = []
for i, (start, end, at, words) in enumerate(CUT["voice"]):
    # Keep breaths outside the nominal in/out points. Trim only in the gaps.
    before, after = .35, .39
    dry = voice[round(HZ*(start-before)):round(HZ*(end+after))]
    dry = filt(dry, 71 if i != 6 else 165, "highpass")
    warm = filt(dry, (115, 320), "bandpass")
    dry = dry + .19*warm
    if i == 6:
        # The line from the film within the film. Keep the time base intact
        # so the playhead stays registered with the original waveform.
        dry = filt(dry, 6350, order=3) + .17*filt(dry, (1050, 3600), "bandpass")
        at = CUT["shots"]["listen"]/FPS + start - 19.55
    # Match the spoken level, excluding silence. Gentle local compression
    # protects soft words without dragging up the breaths between phrases.
    env = np.sqrt(np.maximum(0, ndimage.uniform_filter1d(dry*dry, round(.082*HZ))))
    nominal = np.percentile(env, 78)
    adjust = (nominal/np.maximum(env, nominal*.31))**.35
    dry = dry * ndimage.uniform_filter1d(adjust, round(.079*HZ))
    dry = window(dry, .14, .22)
    level = np.sqrt((dry[env > nominal*.19]**2).mean())
    dry *= power(-21.7 if i not in (2, 6, 11) else -22.25)/level
    stereo = np.repeat(dry[:, None], 2, axis=1)
    insert(dialogue, at-before, stereo)
    insert(space, at-before, stereo * (1.7 if i in (6, 11) else 1))
    insert(duck, at-.36, window(np.ones(round((end-start+.9)*HZ), "f"), .32, .56))
    subs.append(f"{i+1}\n{timecode(at-.045)} --> {timecode(at+end-start+.11)}\n{words}\n")

dialogue += room(space, .61, .016, 4850, .057)
# Keep the distant tail of the closing line audible even after the logo fades.
dialogue += room(space, 1.25, .079, 3300, .018)
bed = filt(bed, 25, "highpass")
bed *= power(-5.3-3.7*duck)[:, None]


def event(hit, source, before, after, db, rate=1, pan=0, reverse=False, high=64, low=16000, take=fx):
    """Align the acoustic transient, independent of the clip's handles."""
    x = take[round((source-before)*HZ):round((source+after)*HZ)]
    if reverse:
        x = x[::-1]
    x = window(x, min(.015, before*.32), min(.125, after*.36))
    if rate != 1:
        x = signal.resample(x, round(len(x)/rate), axis=0)
    x = filt(x, (high, low), "bandpass")
    x *= np.sqrt(np.array([[1-pan, 1+pan]], "f"))
    x *= power(db)/max(np.abs(x).max(), 1e-8)
    insert(effects, hit - (after if reverse else before)/rate, x)


# The seven keystrokes travel slightly left to right with the caret.
clicks = [1.17, 1.505, 1.845, 2.165, 1.505, 1.17, 2.165]
for i, frame in enumerate(CUT["type"]):
    event(frame/FPS, clicks[i], .042, .134, [-19,-22,-21,-19,-22,-20,-18][i],
          [1,.97,1.05,.96,.89,1.08,.94][i], -.22+.046*i)
for i, frame in enumerate(CUT["filter"]):
    event(frame/FPS, clicks[3-i], .031, .124, -22+i*.46, 1.02+i*.019, -.1+.04*i)
for i, (action, frame) in enumerate(CUT["keys"].items()):
    pan = .11*math.sin(1.7*i)
    if action in ("open", "readImage", "transcribe", "readGif"):
        event(frame/FPS, 2.52, .14, .42, -19.2, [.99,.87,1.02,.92][i % 4], pan, low=7800)
    elif action in ("paste", "copyText", "saveText"):
        event((frame-3)/FPS, 1.17, .043, .171, -24, .81, -.12)
        event(frame/FPS, 1.505, .044, .192, -16.8, .89, .04)
        event(frame/FPS+.061, 4.605, .09, .65, -26, 1.26, .12)
    elif action in ("highlightText", "highlightGif"):
        event(frame/FPS, 6.08, .041, .39, -23.5, 1.18, -.07, low=8300)
    else:
        event(frame/FPS, clicks[i % len(clicks)], .036, .165, -21.2, 1-.045*(i%4), pan)

# The light is audible before the first letter. Reflected liquid sounds
# carry the edit across the glass occlusions between chapters.
event(.82, 12.35, .43, 1.51, -34, .72, -.14, high=260)
event(2.64, 2.38, 2.18, 2.64, -26, .95, -.17, high=30, take=air)
event(2.82, 6.08, .06, .55, -34, .80, -.27)
for i, name in enumerate(("imageTitle", "videoTitle", "gifTitle")):
    at = CUT["shots"][name]/FPS
    side = -1 if i == 1 else 1
    event(at+.07, [2.26, 7.77, 13.42][i], 1.89, 1.86, [-19,-17,-18][i],
          [1.32, 1.12, 1.10][i], -.08*side, high=28, take=air)
    event(at+.18, 4.605, .071, .98, -29.8, .79+i*.119, .06*side, low=3900)
    event(at+.42, 12.35, .4, 1.67, -35.6, .84+.062*i, .20*side, high=270)
for t, rate, pan in [(18.83, .91, -.16), (22.52, 1.03, .17), (33.09, .84, -.13), (37.95, 1.12, .15)]:
    event(t, 15.125, .115, .799, -36, rate, pan, low=7900)
# Water under the recording and again, a little closer, over the final loop.
for start, db in [(29.3, -42), (47.63, -37), (50.23, -35)]:
    event(start+.35, 8.93, .437, 1.92, db, .49, -.16, high=50, low=1020)
    event(start+1.25, 9.42, .62, 1.64, db-2.6, .44, .36, high=50, low=1020)
event(51.63, 2.31, 2.01, 2.42, -23.8, .78, -.13, high=36, take=air)
event(53.71, 12.23, .36, 1.78, -30, .73, .03, True)
event(54.21, 4.605, .10, .89, -32, .76, -.11)
event(56.58, 13.44, 1.54, 2.0, -26.6, .82, .05, high=32, take=air)
effects += room(effects, .91, .017, 5100, .123)

mix = window(dialogue + bed + effects, .31, .49)
wavfile.write(WORK/"premix.wav", HZ, mix.astype("f"))
(WORK/"OpenCut-for-Raycast.srt").write_text("\n".join(subs), encoding="utf-8")


def measure(file):
    report = subprocess.run(["ffmpeg", "-nostdin", "-hide_banner", "-i", str(file),
                             "-af", "loudnorm=I=-16:TP=-1.8:LRA=11:print_format=json", "-f", "null", "-"],
                            capture_output=True, check=True, text=True).stderr
    return json.JSONDecoder().raw_decode(report[report.rindex("{"):])[0]


# Apply a single gain. A short oversampled peak limiter only catches transients.
meter = measure(WORK/"premix.wav")
gain = -16-float(meter["input_i"])
chain = f"volume={gain:.3f}dB,aresample=192000,alimiter=limit=0.796:attack=4:release=92:level=0:latency=1,aresample=48000"
subprocess.run(["ffmpeg", "-nostdin", "-y", "-loglevel", "error", "-i", str(WORK/"premix.wav"),
                "-af", chain, "-c:a", "pcm_s24le", str(WORK/"mix.wav")], check=True)
result = measure(WORK/"mix.wav")
print("Master", result["input_i"], "LUFS,", result["input_tp"], "dBTP, range", result["input_lra"], "LU")
