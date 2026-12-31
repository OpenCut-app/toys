"""A moving ruby cyclorama. The environment is reflected in the glass.
The ribbons and beads are geometry, including the ones beyond the focal plane.
"""
from math import cos, pi, sin, tau

import bpy
import numpy as np
from mathutils import Matrix, Vector

from glass import finish, group, pos, rotation
from studio import emission, hdr, material, mesh, point, texture


def lights():
    y, x = np.mgrid[0:768, 0:1536].astype("f")
    u = pi - x * (tau/1536)
    v = (y/768 - .5)*pi
    rays = np.stack((np.cos(u)*np.cos(v), np.sin(u)*np.cos(v), np.sin(v)), -1)
    rgb = np.zeros_like(rays) + np.array([.007, .0006, .0011], "f")

    def strip(axis, w, h, color, angle, edge):
        unit = Vector(axis).normalized()
        a = unit.cross(Vector((0, 0, 1))).normalized()
        b = unit.cross(a)
        d = rays @ np.array(unit, "f")
        den = np.maximum(.001, d)
        s, t = rays @ np.array(a, "f") / den, rays @ np.array(b, "f") / den
        xx = (cos(angle)*s - sin(angle)*t) / w
        yy = (sin(angle)*s + cos(angle)*t) / h
        r = (xx**2 + yy**2).clip(0, 6)
        profile = (d > 0) * np.exp(-r**edge)
        rgb[:] += profile[:, :, None] * np.array(color, "f")

    strip((-.64, 1, .49), 1.21, .152, (22, 14, 14.8), -.26, 7)
    strip((-.64, 1, .49), 1.74, .51, (4.4, .11, .13), -.26, 1)
    strip((.24, .45, .68), 1.35, .033, (1.45, .30, .30), .36, 5)
    strip((.94, -.05, -.74), 1.18, .076, (12, .72, .68), .26, 4)
    strip((.98, -.28, -.16), 1.48, .26, (2.4, .006, .018), .27, 1)
    strip((-1, .15, -.31), 1.36, .12, (7, .07, .14), -.24, 4)
    strip((.7, -.26, -1), 1.8, .048, (3, .04, .056), .12, 3)
    strip((.15, -.95, -1), 1.96, .31, (5, .012, .032), .1, 2)
    strip((-.41, .96, -1), 2.45, .23, (2.45, .015, .034), -.16, 1)
    strip((.4, -1, .48), .91, .062, (2.9, .034, .13), .38, 4)
    strip((-1, -.28, .54), 1, .20, (3.3, .16, .19), -.26, 2)
    return hdr("Soft boxes", rgb)


def area(name, tint, size, height):
    data = bpy.data.lights.new(name, "AREA")
    data.shape = "RECTANGLE"
    data.color = tint
    data.size, data.size_y = size, height
    obj = bpy.data.objects.new(name, data)
    bpy.context.collection.objects.link(obj)
    return obj


def lighting(scene):
    g = scene.world.node_tree
    env = g.nodes.new("ShaderNodeTexEnvironment")
    env.image = lights()
    space = g.nodes.new("ShaderNodeTexCoord")
    spin = g.nodes.new("ShaderNodeMapping")
    g.links.new(space.outputs["Generated"], spin.inputs["Vector"])
    g.links.new(spin.outputs["Vector"], env.inputs["Vector"])
    bg = g.nodes["Background"]
    g.links.new(env.outputs[0], bg.inputs[0])
    # The rear cove has very little light directly behind the subject.
    y, x = np.mgrid[-1:1:768j, -1:1:1366j].astype("f")
    pool = np.zeros((*x.shape, 3), "f") + np.array([.0008, .00021, .00046], "f")
    for cx, cy, w, h, power in [
        (-.86, -.46, .57, .88, .028), (.91, .8, .63, .67, .027),
        (.57, .48, .72, .86, .009), (.21, -.98, .5, .6, .008),
        (-1.12, .95, .65, .71, .016),
    ]:
        aura = np.exp(-(((x-cx)/w)**2 + ((y-cy)/h)**2))
        pool += (power*aura[:, :, None]) * np.array((1., .01, .024), "f")
    m, e = emission("Black cherry")
    tex = texture(m, hdr("Velvet cove", pool), e.inputs[0])
    uv = m.node_tree.nodes.new("ShaderNodeTexCoord")
    mapping = m.node_tree.nodes.new("ShaderNodeMapping")
    m.node_tree.links.new(uv.outputs["Window"], mapping.inputs[0])
    m.node_tree.links.new(mapping.outputs[0], tex.inputs[0])
    wall = mesh("Cove", [(-80, -80, -40), (80, -80, -40), (80, 80, -40), (-80, 80, -40)],
                [(0, 1, 2, 3)], m)
    wall.visible_glossy = wall.visible_transmission = wall.visible_shadow = wall.visible_diffuse = False
    red = area("Travelling red strip", (1., .0045, .013), 1.6, .11)
    soft = area("Ivory bounce", (1., .91, .85), 2.6, .09)
    def expose(t, center, width, gain=1, edge=1):
        a = t*.61
        spin.inputs["Rotation"].default_value = (.085*sin(a), .15*cos(a*.67), .25*sin(a*.74))
        bg.inputs[1].default_value = gain
        e.inputs[1].default_value = gain*(.75 + .25*sin(a*.74))
        mapping.inputs[1].default_value = (.081*sin(a), .065*cos(a), 0)
        red.location = pos(*center) + pos(-.42*width, -.23*width + .18*width*cos(a), .23*width)
        point(red, pos(*center))
        red.data.energy = .00019*width**2 * edge
        soft.location = pos(*center) + pos(.32*width*cos(a), -.52*width, .36*width)
        point(soft, pos(*center))
        soft.data.energy = .00008*width**2 * edge
    return expose


def interpolate(knots, steps=14):
    ctrl = np.array(knots, "f")
    padded = np.vstack([2*ctrl[0]-ctrl[1], ctrl, 2*ctrl[-1]-ctrl[-2]])
    t = np.linspace(0, 1, steps, endpoint=False, dtype="f")[:, None]
    sections = []
    for a, b, c, d in zip(padded, padded[1:], padded[2:], padded[3:]):
        sections.append(b + .5*t*((c-a) + t*(2*a - 5*b + 4*c - d + t*(3*(b-c)+d-a))))
    return np.vstack([*sections, ctrl[-1]])


def normalize(a):
    return a / np.maximum(.00001, np.linalg.norm(a, axis=1, keepdims=True))



def matrix_glints(mat):
    """Moving rows of ember-sized lights embedded in the smaller veins."""
    graph = mat.node_tree

    def wire(src, node, i):
        if isinstance(src, (tuple, float, int)):
            node.inputs[i].default_value = src
        else:
            graph.links.new(src, node.inputs[i])

    def vec(op, a, b=None):
        node = graph.nodes.new("ShaderNodeVectorMath")
        node.operation = op
        wire(a, node, 0)
        if b is not None:
            wire(b, node, 1)
        return node.outputs[1 if op == "LENGTH" else 0]

    def op(name, a, b=None):
        node = graph.nodes.new("ShaderNodeMath")
        node.operation = name
        wire(a, node, 0)
        if b is not None:
            wire(b, node, 1)
        return node.outputs[0]

    uv = graph.nodes.new("ShaderNodeTexCoord").outputs["UV"]
    shift = graph.nodes.new("ShaderNodeValue").outputs[0]
    offset = graph.nodes.new("ShaderNodeCombineXYZ")
    wire(shift, offset, 0)
    grid = vec("ADD", vec("MULTIPLY", uv, (85, 15, 0)), offset.outputs[0])
    half = vec("SUBTRACT", vec("FRACTION", grid), (.5, .5, 0))
    distance = vec("LENGTH", half)
    body = op("MINIMUM", 1, op("MAXIMUM", 0, op("MULTIPLY", op("SUBTRACT", .21, distance), 9)))
    along = graph.nodes.new("ShaderNodeSeparateXYZ")
    wire(uv, along, 0)
    wave = op("ADD", op("MULTIPLY", along.outputs[0], 15), op("MULTIPLY", shift, .45))
    glint = op("POWER", op("MAXIMUM", 0, op("SINE", wave)), 5)
    energy = op("MULTIPLY", body, op("ADD", .68, op("MULTIPLY", glint, 3.6)))
    bs = graph.nodes["Principled BSDF"]
    bs.inputs["Emission Color"].default_value = (1, .013, .018, 1)
    graph.links.new(energy, bs.inputs["Emission Strength"])
    return shift


class Current:
    """A closed, twisting ribbon with pulses travelling along its arc."""
    def __init__(self, parent, mat, path, seed, flat=.64, sides=48):
        points = interpolate(path, 20)
        self.center = points[:, :3] * np.array([.01, -.01, .01], "f")
        self.r = points[:, 3:4] * .01
        self.seed, self.flat = seed, flat
        self.u = np.linspace(0, 1, len(points), dtype="f")[:, None]
        self.v = np.linspace(0, tau, sides, endpoint=False, dtype="f")[None, :]
        xyz = self.geometry(0)
        idx = np.arange(len(points)*sides).reshape(-1, sides)
        quads = np.stack([idx[:-1], np.roll(idx[:-1], -1, axis=1),
                          np.roll(idx[1:], -1, axis=1), idx[1:]], -1).reshape(-1, 4)
        self.obj = mesh("Red current", xyz.reshape(-1, 3).tolist(), quads.tolist(), mat, smooth=True)
        self.obj.parent = parent
        # A separate UV at the closing seam prevents a burst of repeated
        # dots on the last polygon of each ring.
        n = len(points)-1
        u, v = np.mgrid[0:n, 0:sides]
        start = np.stack((u/n, v/sides), axis=-1)
        corners = np.array([(0, 0), (0, 1/sides), (1/n, 1/sides), (1/n, 0)])
        uv = (start[:, :, None, :] + corners).astype("f")
        self.obj.data.uv_layers.new().data.foreach_set("uv", uv.ravel())

    def geometry(self, t):
        u, v, k = self.u, self.v, self.seed
        wave = tau * u + k - .74*t
        center = self.center.copy()
        center[:, :1] += .22*np.sin(wave) + .09*np.cos(1.7*wave+1.4)
        center[:, 1:2] += .19*np.cos(wave) + .081*np.sin(wave*2.7+.64*t)
        center[:, 2:] += .18*np.sin(1.52*wave + k)
        axis = normalize(np.gradient(center, axis=0))
        a = normalize(np.cross(axis, np.array((0, 0, 1), "f")))
        b = np.cross(axis, a)
        twist = v + 1.5*np.sin(wave*.84) + 1.4*u
        radius = self.r * (1. + .17*np.cos(2.36*wave) + .08*np.cos(4*wave+.8*t)
                            + .076*np.cos(3*v-2*wave) + .048*np.sin(2*v+3*wave))
        return (center[:, None, :] + a[:, None, :]*(radius*np.cos(twist))[:, :, None]
                + b[:, None, :]*(self.flat*radius*np.sin(twist))[:, :, None]).astype("f")

    def pose(self, t):
        self.obj.data.vertices.foreach_set("co", self.geometry(t).ravel())
        self.obj.data.update()


def bead_mesh(mat):
    bpy.ops.mesh.primitive_uv_sphere_add(radius=1, segments=48, ring_count=28)
    bead = bpy.context.object
    bead.data.materials.append(mat)
    bpy.ops.object.shade_smooth()
    return bead


class Blood:
    def __init__(self):
        self.root = group("Blood")
        ruby = finish(material("Ruby", (.27, .0011, .0046), .047), Transmission_Weight=1.,
                      Coat_Weight=.39, Coat_Roughness=.055, IOR=1.39)
        garnet = finish(material("Garnet", (.117, .0006, .0029), .072), Transmission_Weight=.9,
                        Coat_Weight=.38, Coat_Roughness=.054, IOR=1.42)
        self.glints = matrix_glints(garnet)
        self.flows = [
            Current(self.root, ruby, [
                (-690, 325, 280, 150), (-521, 227, 133, 98), (-475, 139, 20, 67),
                (-399, 121, -35, 44), (-302, 171, -76, 33), (-201, 202, -145, 17),
                (-126, 181, -214, 9.2), (-29, 136, -282, 2.8), (86, 109, -315, .12),
            ], 1.3, .68),
            Current(self.root, ruby, [
                (-148, -166, -355, .2), (-39, -136, -270, 4.3), (69, -125, -171, 13),
                (180, -171, -89, 29), (302, -195, -34, 41), (397, -148, -40, 35),
                (477, -106, 34, 24), (556, -133, 108, 48), (716, -312, 240, 107),
            ], 4.1, .64),
            Current(self.root, garnet, [
                (-860, -143, -40, 74), (-550, -126, -80, 35), (-458, -168, -133, 13),
                (-340, -184, -171, 8), (-210, -160, -232, 2), (-103, -120, -287, .12),
            ], 3.2, .47),
            Current(self.root, garnet, [
                (8, 151, -398, .1), (174, 166, -260, 3), (266, 151, -202, 11),
                (391, 177, -88, 18), (523, 250, -3, 32), (708, 251, 60, 59),
            ], 5.2, .52),
        ]
        # Loose pearls in distinct focal planes. No particle simulation cache.
        places = [(-358, -99, -25, 16), (-316, -135, 8, 4.1), (-295, -147, -64, 7.1),
                  (-274, -110, -80, 2.1), (-215, -160, -96, 3.5), (-155, -105, -78, 4.4),
                  (-398, 31, 30, 7.2), (-330, 93, -23, 8.6), (-296, 82, -5, 3.2),
                  (-271, 126, -41, 12.6), (-222, 132, 25, 3.4), (-139, 159, -134, 5.5),
                  (177, 123, 32, 4.2), (234, 98, -65, 6.7), (259, 133, -96, 3.6),
                  (297, 124, -13, 16.9), (347, 84, 19, 9.3), (370, 45, -19, 3.2),
                  (392, -34, -35, 12.8), (302, -110, 31, 4.8), (302, -87, -17, 7.2),
                  (225, -125, -61, 3.1), (132, -125, -87, 5.5), (-37, -207, 34, 4.5),
                  (433, 211, 245, 76), (-426, -238, 290, 82), (350, -257, 203, 32)]
        self.beads = []
        master = bead_mesh(ruby)
        for i, placement in enumerate(places):
            bead = master if not i else master.copy()
            if i:
                bpy.context.collection.objects.link(bead)
            bead.name = "Suspended drop"
            bead.parent = self.root
            self.beads.append((bead, placement))

    def pose(self, t, center, width, angles=(0, 0, 0), flip=False):
        self.glints.default_value = -3.1*t
        self.root.matrix_world = (Matrix.Translation(pos(*center)) @ rotation(*angles)
                                  @ Matrix.Scale(width/800, 4)
                                  @ Matrix.Rotation(pi if flip else 0, 4, "Z"))
        for flow in self.flows:
            flow.pose(t)
        for i, (bead, (x, y, z, r)) in enumerate(self.beads):
            a = .55*t + 1.81*i
            bead.location = pos(x + (13+i%5)*sin(a), y+(19+i%6)*cos(a*.94), z + 24*sin(a*.83))
            wobble = .05*sin(2.2*a)
            bead.scale = Vector((1+wobble, 1-wobble, 1)) * (.01*r)
            bead.rotation_euler[2] = .35*sin(a)
