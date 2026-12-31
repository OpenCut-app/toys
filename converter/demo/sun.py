"""A four-second periodic ocean plate. The camera, sky and ridges are fixed.
Every moving highlight is a Cycles reflection in the travelling wave field.
"""
import math
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "demos" / "film"))
from studio import emission, glow, hdr, material, mesh, point, render, setup, texture

args, scene, camera = setup(960, 12)
camera.location = (0, 0, 1.94)
camera.data.lens = 60
point(camera, (0, 80, 2.72))
glow(scene, .81, .48, .70)
rng = np.random.default_rng(108)


def sky():
    z, x = np.mgrid[-4:34:1000j, -62:62:3400j].astype("f")
    r = np.hypot(x - 1.8, z - 6.05)
    # A red-to-violet inversion layer and the long glow of the last stars.
    rgb = np.zeros((*x.shape, 3), "f")
    for color, falloff in [
        ((.006, .002, .010), np.ones_like(x)),
        ((.31, .002, .016), np.exp(-((z-4) / 8.7)**2)),
        ((.55, .055, .004), np.exp(-((z-2) / 4.2)**2)),
        ((1.24, .061, .003), np.exp(-r / 8.0)),
        ((1.32, .073, .013), np.exp(-r / 3.8)),
        ((1., .20, .04), np.exp(-((r-4.25)/1.4)**2)),
        ((3.7, 1.6, .7), np.clip((4.34-r)*18, 0, 1) * np.clip(.40 + (z-3)/10, .35, 1)),
    ]:
        rgb += falloff[:, :, None] * np.array(color, "f")
    # Fibrous upper air. Thin crosswind streaks across the disk.
    for _ in range(110):
        h = rng.uniform(2, 22)
        u = rng.uniform(-48, 48)
        height = rng.exponential(.095) + .014
        width = rng.uniform(1.3, 10)
        loc = np.s_[max(0, int((h+4-4*height)*26)):int((h+4+4*height)*27), :]
        haze = np.exp(-(((z[loc] - h + (x[loc]-u)*.002)/height)**2 + ((x[loc]-u)/width)**2))
        rgb[loc] *= 1 - rng.uniform(.025, .24) * haze[:, :, None]
    for _ in range(220):
        j, i = rng.integers(455, 744), rng.integers(700, 2700)
        rgb[j, i] += rng.uniform(.06, .48) * np.array([1., .72, .50])
    m, e = emission("Corona")
    texture(m, hdr("First light", rgb), e.inputs[0])
    mesh("Sky", [(-62, 120, -4), (62, 120, -4), (62, 120, 34), (-62, 120, 34)],
         [(0, 1, 2, 3)], m, [(0, 0), (1, 0), (1, 1), (0, 1)])


def ridge(depth, color, profile):
    x = np.linspace(-48, 48, 2401)
    h = np.interp(x, *zip(*profile))
    noise = np.zeros_like(x)
    for count in (12, 24, 48, 92, 175, 340, 670, 1340):
        noise += np.interp(x, np.linspace(-48, 48, count), rng.normal(size=count)) * (12/count)**.68
    height = np.maximum(0, h + noise * np.clip(h * .09, .04, .85))
    # Profiles are in screen units. Anchor each layer at its own water line.
    vertices = [(u * depth / 120, depth, v) for u, y in zip(x, height) for v in (-.6, y * depth / 120)]
    faces = [(i, i+2, i+3, i+1) for i in range(0, len(vertices)-2, 2)]
    mesh("Ridge", vertices, faces, emission("Atmospheric layer", color)[0])


sky()
ridge(107, (.49, .037, .033), [(-48, 9), (-33, 6), (-21, 6.5), (-15, 4), (-11, 5), (-2, 1.25),
                                (6, 1.3), (14, 4), (20, 6.6), (24, 5.2), (36, 8.4), (48, 12)])
ridge(89, (.21, .009, .021), [(-48, 10), (-26, 5), (-22, 3.8), (-15, 5), (-7, 2), (-4, -.4),
                               (4, -.2), (7, 1.3), (14, 2.8), (24, 6), (30, 7), (35, 6), (48, 13)])
ridge(64, (.062, .002, .010), [(-48, 6), (-31, 8.5), (-23, 3.9), (-14, 2.35), (-10, -.5),
                                (8, -.3), (16, 1.24), (25, 4.8), (34, 3.9), (48, 9)])
ridge(42, (.012, .001, .004), [(-48, 10), (-34, 4.7), (-26, 2), (-16, .4), (-14, -.5),
                                (16, -.3), (22, 2.2), (27, 2), (35, 7), (48, 12)])

# Perspective spacing keeps a fine mesh at the front of the frame.
ny, nx = 600, 580
y = np.geomspace(9.8, 118, ny).astype("f")[:, None]
x = y * np.linspace(-.38, .38, nx, dtype="f")[None, :]
xyz = np.zeros((ny, nx, 3), "f")
xyz[:, :, 0] = x
xyz[:, :, 1] = y
indices = np.arange(ny*nx).reshape(ny, nx)[:-1, :-1].ravel()
quads = np.stack((indices, indices+1, indices+nx+1, indices+nx), -1)
ocean = material("Obsidian sea", (.66, .51, .58), .085, 1)
surface = mesh("Long swell", xyz.reshape(-1, 3).tolist(), quads.tolist(), ocean, smooth=True)
modes = []
for k in range(26):
    wavelength = 2.7 * .848**k
    direction = rng.uniform(-.64, .64)
    phase = (x*math.sin(direction) + y*math.cos(direction)) * (math.tau / wavelength) + rng.uniform(0, 6.28)
    omega = max(1, round(2 * math.sqrt(1.56/wavelength)))
    amplitude = (.0046 * wavelength**.91) / (1. + (y/(wavelength * 140))**4)
    modes.append((np.sin(phase)*amplitude, np.cos(phase)*amplitude, omega))


def animate(frame):
    h = xyz[:, :, 2]
    h.fill(0)
    for a, b, freq in modes:
        t = math.tau * frame * freq / 96
        h += a * math.cos(t) + b * math.sin(t)
    surface.data.vertices.foreach_set("co", xyz.ravel())
    surface.data.update()


render(args, scene, animate)
