"""A macro lens and machined display panels. All layout distances are in
points at the screen surface. Positive depth raises an object off the glass.
"""
from functools import lru_cache
from math import cos, radians, sin

import bpy
import numpy as np
from mathutils import Matrix, Vector

from studio import emission, material, mesh, texture


def pos(x, y, z=0):
    return Vector((x*.01, -y*.01, z*.01))


def rotation(yaw=0, pitch=0, roll=0):
    return (Matrix.Rotation(radians(yaw), 4, "Y") @ Matrix.Rotation(radians(pitch), 4, "X")
            @ Matrix.Rotation(radians(roll), 4, "Z"))


def lens(camera, center, width, angles, focus, stop=.32, focal=72):
    r = rotation(*angles)
    camera.data.lens = focal
    camera.matrix_world = (Matrix.Translation(pos(*center)) @ r
                           @ Matrix.Translation(Vector((0, 0, width*.01*focal/36))))
    dof = camera.data.dof
    dof.use_dof = True
    dof.aperture_fstop = stop
    dof.aperture_blades = 9
    dof.aperture_ratio = 1.14
    dof.focus_distance = (camera.matrix_world.translation - pos(*focus)).dot(r.to_3x3().col[2])


def group(name):
    obj = bpy.data.objects.new(name, None)
    bpy.context.collection.objects.link(obj)
    return obj


@lru_cache
def typeface(path):
    return bpy.data.fonts.load(str(path), check_existing=True)


def letters(parent, text, font, height, mat, depth=.8, bevel=.24, spacing=1):
    data = bpy.data.curves.new(text, type="FONT")
    data.body = text
    data.font = typeface(font)
    data.size = height*.01
    data.space_character = spacing
    data.resolution_u = 18
    data.extrude = depth*.01
    data.bevel_depth = bevel*.01
    data.bevel_resolution = 5
    obj = bpy.data.objects.new(text, data)
    bpy.context.collection.objects.link(obj)
    data.materials.append(mat)
    obj.parent = parent
    bpy.context.view_layer.update()
    return obj


def center_text(obj, x, y, z):
    bounds = np.array(obj.bound_box)
    dx, dy, _ = bounds.mean(axis=0)
    obj.location = pos(x, y, z) - Vector((dx, dy, 0))


def show(root, on):
    for obj in root.children_recursive:
        if obj.hide_render == on:
            obj.hide_render = not on


def finish(m, **values):
    node = m.node_tree.nodes["Principled BSDF"]
    for key, value in values.items():
        node.inputs[key.replace("_", " ")].default_value = value
    return m


def contour(width, height, radius, divisions=18):
    for u, v, angle in [(width-radius, radius, 0), (radius, radius, 90),
                        (radius, height-radius, 180), (width-radius, height-radius, 270)]:
        for i in range(divisions+1):
            t = radians(angle + 90*i/divisions)
            yield (u + radius*cos(t), v - radius*sin(t))


def face(parent, name, w, h, r, mat, z=0):
    coords = list(contour(w, h, r))
    verts = [pos(x, y, z) for x, y in coords]
    # Triangulate from the center so the texture interpolation is stable
    # even at grazing angles on a long, rounded rectangle.
    verts.append(pos(w/2, h/2, z))
    count = len(coords)
    indices = [(count, i, (i+1) % count) for i in range(count)]
    uv = [(x/w, 1-y/h) for x, y in coords] + [(.5, .5)]
    obj = mesh(name, verts, indices, mat, uv)
    obj.parent = parent
    return obj


def bezel(parent, w, h, r, profile, mat, name="Edge"):
    verts = []
    indices = []
    for pad, z in profile:
        coords = list(contour(w+2*pad, h+2*pad, r+pad))
        n, start = len(coords), len(verts)
        verts.extend(pos(x-pad, y-pad, z) for x, y in coords)
        if start:
            for j in range(n):
                a, b = start+j, start+(j+1) % n
                indices.append((a-n, a, b, b-n))
    obj = mesh(name, verts, indices, mat, smooth=True)
    obj.parent = parent
    return obj


@lru_cache
def chrome():
    return finish(material("Polished graphite", (.19, .18, .19), .20, .87), Coat_Weight=.22)


@lru_cache
def casing():
    return material("Black anodized alloy", (.024, .023, .030), .28, .79)


@lru_cache
def filament():
    return emission("Light at the seam", (1.42, .017, .026), .66)[0]


def surface(name, w, h, light):
    m = finish(material(name, (.003, .002, .003), .31), Specular_IOR_Level=.045)
    g = m.node_tree
    bs = g.nodes["Principled BSDF"]
    tex = texture(m, None, bs.inputs["Emission Color"])
    tex.interpolation = "Linear"
    strength = bs.inputs["Emission Strength"]
    if not light:
        strength.default_value = 1
        return m, tex, strength, None
    uv = g.nodes.new("ShaderNodeTexCoord")
    def vector(op, a, b=None):
        n = g.nodes.new("ShaderNodeVectorMath")
        n.operation = op
        g.links.new(a, n.inputs[0])
        if b is not None:
            g.links.new(b, n.inputs[1])
        return n
    center = vector("SUBTRACT", uv.outputs["UV"])
    scale = vector("MULTIPLY", center.outputs[0])
    d2 = vector("DOT_PRODUCT", scale.outputs[0], scale.outputs[0])
    negate = g.nodes.new("ShaderNodeMath")
    negate.operation = "MULTIPLY"
    negate.inputs[1].default_value = -1
    g.links.new(d2.outputs[1], negate.inputs[0])
    gaussian = g.nodes.new("ShaderNodeMath")
    gaussian.operation = "EXPONENT"
    g.links.new(negate.outputs[0], gaussian.inputs[0])
    mix = g.nodes.new("ShaderNodeMath")
    mix.operation = "MULTIPLY_ADD"
    g.links.new(gaussian.outputs[0], mix.inputs[0])
    g.links.new(mix.outputs[0], strength)

    def spot(x, y, rx, ry, key=1.13, fill=.085):
        center.inputs[1].default_value = (x/w, 1-y/h, 0)
        scale.inputs[1].default_value = (w/rx, h/ry, 1)
        mix.inputs[1].default_value = key
        mix.inputs[2].default_value = fill

    spot(w/2, h/2, w*.6, h*.6)
    return m, tex, strength, spot


class Panel:
    def __init__(self, name, w, h, radius=18, edge=1, light=True, backing=True):
        self.root = group(name)
        self.w, self.h = w, h
        self.visible = True
        self.file = None
        mat, self.tex, self.power, self.spot = surface(name, w, h, light)
        face(self.root, "Glass", w, h, radius, mat)
        if backing:
            def ring(profile, metal):
                bezel(self.root, w, h, radius, [(a*edge, z*edge) for a, z in profile], metal)
            ring([(-.2, -.06), (.28, .1), (.59, .08), (.91, -.12), (1.18, -.56)], chrome())
            ring([(1.17, -.5), (1.34, -.95), (1.34, -2.72), (1.22, -3.1)], casing())
            ring([(1.23, -3.05), (1.24, -3.35), (1.08, -3.6)], filament())
            ring([(1.1, -3.5), (1.19, -4.1), (1.18, -6.5), (.7, -7.5), (-.8, -8.25)], casing())
            face(self.root, "Back", w, h, radius, casing(), -8.2*edge)

    def show(self, on):
        if on != self.visible:
            show(self.root, on)
            self.visible = on

    def place(self, x, y, z, angles=(0, 0, 0), scale=1):
        self.root.matrix_world = (Matrix.Translation(pos(x, y, z)) @ rotation(*angles)
                                  @ Matrix.Scale(scale, 4) @ Matrix.Translation(-pos(self.w/2, self.h/2)))
        self.show(True)

    def load(self, path):
        if self.file == path:
            return
        old = self.tex.image
        self.file = path
        self.tex.image = bpy.data.images.load(str(path), check_existing=True)
        if old is not None and not old.users:
            bpy.data.images.remove(old)
