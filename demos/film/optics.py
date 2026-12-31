"""In-camera effects for etched lettering and near-lens liquid wipes."""

from mathutils import Matrix

from blood import Current
from glass import finish, group, rotation
from studio import material


def lettering(name, color, sheen, intensity, energy):
    """The same grazing light sweeps across both halves of a title."""
    mat = finish(material(name, sheen, .158, .57), Coat_Weight=.31, Coat_Roughness=.099,
                 Emission_Color=(*color, 1))
    g = mat.node_tree
    loc = g.nodes.new("ShaderNodeNewGeometry")
    dot = g.nodes.new("ShaderNodeVectorMath")
    dot.operation = "DOT_PRODUCT"
    dot.inputs[1].default_value = (1, -.28, .04)
    g.links.new(loc.outputs["Position"], dot.inputs[0])
    offset = g.nodes.new("ShaderNodeMath")
    offset.operation = "SUBTRACT"
    g.links.new(dot.outputs["Value"], offset.inputs[0])
    r = g.nodes.new("ShaderNodeMath")
    r.operation = "MULTIPLY"
    for i in [0, 1]:
        g.links.new(offset.outputs[0], r.inputs[i])
    scale = g.nodes.new("ShaderNodeMath")
    scale.operation = "MULTIPLY"
    scale.inputs[1].default_value = -2.54
    g.links.new(r.outputs[0], scale.inputs[0])
    light = g.nodes.new("ShaderNodeMath")
    light.operation = "EXPONENT"
    g.links.new(scale.outputs[0], light.inputs[0])
    gain = g.nodes.new("ShaderNodeMath")
    gain.operation = "MULTIPLY_ADD"
    gain.inputs[1].default_value = energy
    gain.inputs[2].default_value = intensity
    g.links.new(light.outputs[0], gain.inputs[0])
    g.links.new(gain.outputs[0], g.nodes["Principled BSDF"].inputs["Emission Strength"])
    return mat, offset.inputs[1]


class Veil:
    """The camera passes behind a close, red meniscus over a chapter cut."""
    def __init__(self):
        liquid = finish(material("Meniscus", (.064, .0003, .0011), .16, .43),
                        Coat_Weight=.52, Coat_Roughness=.10, Transmission_Weight=.09, IOR=1.38)
        root = self.root = group("Lens veil")
        self.drop = Current(root, liquid, [
            (-88, -1500, 0, 595), (139, -840, -90, 600), (133, -370, -80, 628),
            (0, 40, -80, 676), (-63, 367, -80, 624), (-241, 922, 6, 575),
            (-510, 1460, 64, 420),
        ], 6.9, .51, 72)
        self.drop.obj.visible_shadow = False
        self.drop.obj.visible_glossy = False
        self.drop.obj.visible_transmission = False

    def pass_lens(self, cam, time, reverse, roll=0):
        self.drop.obj.hide_render = abs(time) >= 1
        if self.drop.obj.hide_render:
            return
        self.drop.pose(6.6 + time*.57)
        z = cam.data.dof.focus_distance*.48
        width = z*36/cam.data.lens
        self.root.matrix_world = (cam.matrix_world @ Matrix.Translation((0, 0, -z))
                                  @ rotation(0, 0, roll+(180 if reverse else 0))
                                  @ Matrix.Translation((width*1.78*time, 0, 0))
                                  @ Matrix.Scale(width/8., 4))
