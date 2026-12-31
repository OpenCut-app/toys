"""Small Cycles studio shared by the product film and the footage inside it."""
import argparse
import sys
import time
from pathlib import Path

import bpy
import numpy as np
from mathutils import Vector


def setup(width=1920, samples=16):
    parser = argparse.ArgumentParser()
    parser.add_argument("work", type=Path)
    parser.add_argument("--size", type=int, default=width)
    parser.add_argument("--samples", type=int, default=samples)
    parser.add_argument("--frames", default="0")
    parser.add_argument("--out", default="frames")
    parser.add_argument("--skip", action="store_true")
    args = parser.parse_args(sys.argv[sys.argv.index("--") + 1:])
    bpy.ops.wm.read_factory_settings(use_empty=True)
    s = bpy.context.scene
    s.world = bpy.data.worlds.new("Stage")
    s.world.use_nodes = True
    s.world.node_tree.nodes["Background"].inputs[0].default_value = (.001, .0001, .0002, 1)
    s.world.cycles.sampling_method = "NONE"
    s.render.engine = "CYCLES"
    s.render.resolution_x = args.size
    s.render.resolution_y = round(args.size * 9 / 16)
    s.render.resolution_percentage = 100
    s.render.fps = 24
    s.render.dither_intensity = 1.0
    s.render.image_settings.file_format = "PNG"
    s.render.image_settings.color_mode = "RGB"
    s.render.image_settings.compression = 12
    s.render.use_persistent_data = True
    s.view_settings.view_transform = "Standard"
    s.cycles.samples = args.samples
    s.cycles.use_adaptive_sampling = False
    s.cycles.use_denoising = True
    s.cycles.max_bounces = 5
    s.cycles.diffuse_bounces = 1
    s.cycles.filter_width = 1.0
    s.cycles.use_animated_seed = False
    devices = bpy.context.preferences.addons["cycles"].preferences
    if any(d.type == "OPTIX" for d in devices.get_devices_for_type("OPTIX") or ()):
        devices.compute_device_type = "OPTIX"
        for d in devices.devices:
            d.use = d.type == "OPTIX"
        s.cycles.device = "GPU"
        s.cycles.denoiser = "OPTIX"
    bpy.ops.object.camera_add()
    s.camera = bpy.context.object
    s.camera.data.clip_start = .016
    s.camera.data.clip_end = 450
    return args, s, s.camera


def render(args, s, animate):
    folder = args.work / args.out
    folder.mkdir(parents=True, exist_ok=True)
    frames = []
    for span in args.frames.split(","):
        parts = [int(x) for x in span.split(":")]
        frames.extend(range(*parts) if len(parts) > 1 else parts)
    start = time.monotonic()
    for i, frame in enumerate(frames):
        path = folder / f"{frame:04d}.png"
        if args.skip and path.exists():
            continue
        animate(frame)
        s.render.filepath = str(path)
        bpy.ops.render.render(write_still=True)
        print(f"Shot {frame:04d} ({i+1}/{len(frames)}) {time.monotonic()-start:.1f}s", flush=True)


def glow(s, threshold=1.03, strength=.72, scale=.63):
    comp = bpy.data.node_groups.new("Lens", "CompositorNodeTree")
    s.compositing_node_group = comp
    comp.interface.new_socket(name="Image", in_out="OUTPUT", socket_type="NodeSocketColor")
    node = comp.nodes.new("CompositorNodeGlare")
    for key, value in (("Type", "Fog Glow"), ("Quality", "High"), ("Threshold", threshold),
                       ("Size", scale), ("Strength", strength)):
        node.inputs[key].default_value = value
    comp.links.new(comp.nodes.new("CompositorNodeRLayers").outputs[0], node.inputs["Image"])
    comp.links.new(node.outputs[0], comp.nodes.new("NodeGroupOutput").inputs[0])


def point(obj, target):
    obj.rotation_euler = (Vector(target) - obj.location).to_track_quat("-Z", "Y").to_euler()


def mesh(name, verts, faces, mat, uv=None, smooth=False):
    data = bpy.data.meshes.new(name)
    data.from_pydata(verts, [], faces)
    data.update()
    if uv is not None:
        coords = data.uv_layers.new()
        for loop in data.loops:
            coords.data[loop.index].uv = uv[loop.vertex_index]
    if smooth:
        data.polygons.foreach_set("use_smooth", np.ones(len(faces), dtype=bool))
    obj = bpy.data.objects.new(name, data)
    bpy.context.collection.objects.link(obj)
    data.materials.append(mat)
    return obj


def material(name, color=(0, 0, 0), rough=.24, metal=0):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    m.cycles.emission_sampling = "NONE"
    shader = m.node_tree.nodes["Principled BSDF"]
    shader.inputs["Base Color"].default_value = (*color, 1.0)
    shader.inputs["Roughness"].default_value = rough
    shader.inputs["Metallic"].default_value = metal
    return m


def emission(name, color=(1, 1, 1), strength=1):
    m = material(name)
    g = m.node_tree
    e = g.nodes.new("ShaderNodeEmission")
    e.inputs[0].default_value = (*color, 1.)
    e.inputs[1].default_value = strength
    g.links.new(e.outputs[0], g.nodes["Material Output"].inputs[0])
    return m, e


def hdr(name, rgb):
    h, w, _ = rgb.shape
    image = bpy.data.images.new(name, width=w, height=h, float_buffer=True)
    pixels = np.ones((h, w, 4), dtype="f")
    pixels[:, :, :3] = rgb
    image.pixels.foreach_set(pixels.ravel())
    return image


def texture(m, image, dest):
    tex = m.node_tree.nodes.new("ShaderNodeTexImage")
    tex.image = image
    tex.extension = "EXTEND"
    m.node_tree.links.new(tex.outputs["Color"], dest)
    return tex
