"""Camera choreography for OpenCut for Raycast. Rendered with Blender in background mode."""
import json
from math import cos, exp, tau
from pathlib import Path
import sys

import numpy as np
from mathutils import Vector

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parents[1] / "demos" / "film"))
from studio import emission, glow, material, mesh, render, setup
from glass import Panel, bezel, face, finish, group, lens, pos, show
from glass import letters, center_text, contour
from blood import Blood, lighting
from optics import Veil, lettering

args, scene, camera = setup()
root = args.work
cut = json.loads((HERE / "cut.json").read_text())
keys = cut["keys"]
shots = cut["shots"]
plates = root / "plates"
carets = json.loads((plates / "carets.json").read_text())
glow(scene, .97, .54, .62)
expose = lighting(scene)
blood = Blood()
veil = Veil()
launcher = Panel("Raycast", 754, 610, 18)
beam, beam_light = emission("Insertion point", (1.0, .86, .86), 1.35)
caret = face(launcher.root, "Caret", 1.72, 24, .81, beam, .07)


def smooth(x):
    x = max(0., min(x, 1.))
    return x*x*(3-2*x)


def ramp(a, b):
    return smooth((f-a)/(b-a))


def mix(a, b, t):
    return a + (b-a)*t


def pulse(frame, width):
    return exp(-((f-frame)/width)**2)


def ui(name, spot, blink=0):
    launcher.show(True)
    launcher.load(plates/(name+".png"))
    launcher.spot(*spot)
    caret.hide_render = name not in carets or blink <= 0
    if not caret.hide_render:
        x, y, h = carets[name]
        caret.location = pos(x, y-h/2, .06)
        caret.scale[1] = h/24
        beam_light.inputs[1].default_value = blink


def launch():
    # The first rack runs along the line of type. The second crosses the
    # glass to the command. The rest of the window remains in shadow.
    n = sum(f >= i for i in cut["type"])
    open_light = ramp(4, 79)
    typing = ramp(82, 144)
    follow = ramp(132, 169)
    move = ramp(-8, 141)
    enter = pulse(keys["open"]+1, 3.2)
    spot_x = 47 + 54*open_light + 26*typing - 13*follow
    x = 81 + 91*move - 15*follow
    y = 31 + 71*move + 19*follow
    width = 216 + 294*move - enter*2
    angles = (-32+18*move+5*follow, -16-7*move, -5+2.6*move)
    if f >= 164:
        # Matched close-up on the selected row. The neighboring commands
        # sit in front of and behind the very narrow focal plane.
        push = ramp(151, 213)
        x, y = 126 - 3*push, 135
        width = 349 - 41*push - 2*enter
        angles = (7-4*push, 31-4*push, 3.2-1.6*push)
    lens(camera, (x, y), width, angles, (57+55*typing, 34+99*follow, 0), .155+.05*move)
    light = .12+.95*open_light
    ui("q"+str(n), (spot_x, 34+99*follow, 94+58*move, 37+18*move - 11*follow,
                    light + enter*.24, .015+.065*move),
       (.5+.5*cos(tau*f/26))**.3*1.38 if n == 0 else (1.24-.97*follow))
    blood.pose(t, (119, 89, -125), 444, (-4, -1, -3))
    expose(t, (spot_x, 39+99*follow), width, .28+.51*open_light, .23+.74*open_light+enter*2)
    scene.view_settings.exposure = -4.35 * (1-open_light) - .07*follow


fonts = root / "fonts"
serif = fonts / "instrument-serif-400-normal.ttf"
italic = fonts / "instrument-serif-400-italic.ttf"
medium = fonts / "inter-500-normal.ttf"
bold = fonts / "inter-600-normal.ttf"
mono = fonts / "ibm-plex-mono-500-normal.ttf"
ivory, pearl = lettering("Pearl", (.98, .922, .86), (.18, .16, .15), .86, .68)
scarlet, ruby = lettering("Illuminated ruby", (1.0, .009, .021), (.44, .001, .004), .76, 1.24)
props = []


def new_prop(name):
    collection = group(name)
    props.append(collection)
    return collection


def title_card(first, last):
    title = new_prop(first+" "+last)
    a = letters(title, first, serif, 120, ivory, 1.4, .26, .98)
    b = letters(title, last, italic, 124, scarlet, 2.4, .52, .995)
    bounds = np.array(a.bound_box)
    right = bounds[:, 0].max()
    b.location.x = right - np.array(b.bound_box)[:, 0].min() + .21
    bounds = np.vstack([bounds, np.array(b.bound_box) + np.array(b.location)])
    center = (bounds.min(0) + bounds.max(0))*.5
    for obj in [a, b]:
        obj.location -= Vector(center)
    print(first, last, 'width', np.ptp(bounds[:, 0])*100)
    return title


titles = {
    "imageTitle": (title_card("Image to", "text"), 1),
    "videoTitle": (title_card("Video to", "text"), 2),
    "gifTitle": (title_card("Video to", "GIF"), 3)
}


def chapter(shot):
    obj, i = titles[shot]
    show(obj, True)
    start = cut["shots"][shot]
    v = (f-start)/80
    travel = smooth((v+.31)/1.62)
    side = -1 if i == 2 else 1
    frame_width = 846 - 184*travel if i != 2 else 646+190*travel
    pearl.default_value = ruby.default_value = -3.4+7.5*smooth(v)
    pull = 205*(1-ramp(start+5, start+29))
    lens(camera, ((travel-.5)*36*side, 2, 0), frame_width,
         ((travel-.62)*27*side, -9+12*travel, side*(2*travel-1.6)),
         (-198+331*travel, 0, pull), .083+.059*ramp(start+15, start+48), 85)
    blood.pose(t*.93, (0, 0, -21), 823, (-3, -2, 0), i == 2)
    expose(t, (0, 0), 818, .88, .75)
    scene.view_settings.exposure = -.28 - 1.7*(1-ramp(start-3, start+13))



panels = []


def panel(name, w, h, r, edge=.55, light=True):
    item = Panel(name, w, h, r, edge, light)
    panels.append(item)
    return item


note = panel("Screenshot", 480, 195.2, 14, .91, False)
note.load(root / "Screenshot.png")
key_base = finish(material("Double shot ABS", (.031, .027, .036), .31, .45),
                  Coat_Weight=.18, Coat_Roughness=.24)
key_top = finish(material("Obsidian key", (.058, .053, .067), .38, .28),
                 Emission_Color=(.01, .008, .012, 1), Emission_Strength=.57)
ink, _ = emission("Through-key light", (1, .93, .91), .94)
under, under_glow = emission("Key backlight", (1, .004, .011), 1.03)


def keycap(word, w, h):
    parent = new_prop(word)
    bezel(parent, w, h, 7, [(-.4, -.4), (.04, 0), (.7, -.16), (1.54, -.74),
                            (2, -1.6), (3.4, -12.1), (3.3, -13)], key_base)
    face(parent, word, w, h, 7, key_top, -.03)
    bezel(parent, w, h, 7, [(3.3, -13), (3.1, -14.1), (2, -14.5)], under)
    label = letters(parent, word, medium, 19.5 if word == "Ctrl" else 21, ink, .08, .055, .96)
    center_text(label, w/2, h/2, .16)
    return parent, w, h


ctrl, vkey = keycap("Ctrl", 75, 53), keycap("V", 53, 53)


def paste():
    u = ramp(262, 368)
    hit = keys["paste"]
    press = ramp(hit-6, hit+1)
    pull = ramp(310, hit)
    note.place(0, -50+3*u, -8*press, (2-3*u, -3, 0), 1-.022*press)
    note.power.default_value = 1.19-.49*pull
    under_glow.inputs[1].default_value = 1.18+4.1*press
    for i, (key, w, h) in enumerate([ctrl, vkey]):
        show(key, True)
        key.location = pos((-87 if not i else 12), 76-3*u, 38-15*ramp(hit-6+i*3, hit-1+i*3))
        key.rotation_euler[0] = -.14
        key.scale = (1.16, 1.16, 1.16)
    lens(camera, (11-16*u, -9+68*pull), 685-69*u-115*pull, (18-23*u, 2+18*u, -4+6*u),
         (12-16*u, -49+151*pull, 36*pull), .13-.022*pull)
    blood.pose(t, (0, 0, -82), 816, (5, 0, -8))
    expose(t, (0, -21), 771, .76+.12*press, 1.3+1.5*press)


def insert(name, rect, z, spot, scale=1):
    w, h = rect
    pane = menus[rect]
    pane.load(plates/(name+".png"))
    pane.place(209+w/2, 264+h/2, z, scale=scale)
    pane.spot(*spot)
    return pane


menus = {(363, h): panel("Destinations", 363, h, 10) for h in (220, 179, 97)}
actions = panel("Actions", 345, 189, 12, .73)


def picker(is_gif):
    start = shots["gif" if is_gif else "picture"]
    opening = keys["gifMenu" if is_gif else "imageMenu"]
    selecting = keys["highlightGif" if is_gif else "highlightText"]
    down = ramp(start+6, selecting-2)
    choose = ramp(selecting-9, selecting+7)
    drift = ramp(start-12, selecting+36)
    opened = f >= opening
    side = -1 if is_gif else 1
    depth = 85 if is_gif else 126
    focus = 162 + 167*down + depth*choose
    x = 306 - 14*drift
    y = 175 + (158 if is_gif else 182)*down + 29*choose + 7*drift
    width = 494 + 59*down - 51*drift - 25*choose
    lens(camera, (x, y), width, (side*(-18+23*drift), -27+20*drift, side*(4-6.6*drift)),
         (306-61*down, focus, 14*ramp(opening-4, opening+5)), .19+.08*drift)
    file = "video" if is_gif else "picture"
    ui(file+("-open" if opened else ""), (303-64*down, 162+76*down, 177, 69,
                                          1.18-.7*ramp(opening, opening+9), .114))
    if opened:
        lift = ramp(opening-1, opening+6)
        first, selected = ("MP4", "GIF") if is_gif else ("WebP", "Text")
        name = "pick-"+(selected if f >= selecting else first)
        insert(name, (363, 179 if is_gif else 220), 6+8*lift,
               (72, 64+depth*choose, 184, 70, 1.1, .142), .98+.02*lift)
    expose(t, (x, y), width, .4, 2.2)
    blood.pose(t, (305, 214, -221), 713, (0, 0, -4))


def convert_action(is_gif):
    mark = keys["readGif" if is_gif else "readImage"]
    progress = ramp(mark-40, mark+33)
    file = "video" if is_gif else "picture"
    action = "-gif" if is_gif else "-text"
    ui(file + ("-go" if mark <= f < mark+5 else action),
       (505, 585, 153, 43, 1.09+.35*pulse(mark, 2), .052))
    lens(camera, (514+19*progress, 575), 371-62*progress, (18-16*progress, 21+5*progress, 4-6*progress),
         (504+23*progress, 584), .21)
    blood.pose(t, (527, 535, -132), 401, (5, 1, -3))
    expose(t, (514, 558), 392, .73, 1.4)


def transcription_menu():
    progress = ramp(634, 671)
    search = sum(f >= i for i in cut["filter"])
    opening, selected = keys["videoMenu"], keys["selectTranscript"]
    opened = opening <= f < selected
    name = "video-open" if opened else "video-text" if f >= selected else "video"
    ui(name, (293-22*progress, 161+76*progress, 193, 72, .58 if opened else 1.1, .127))
    if opened:
        if search:
            menus[(363, 179)].show(False)
            insert("filter-"+"text"[:search], (363, 97), 14, (83, 61, 164, 71, .97, .18))
        else:
            insert("pick-MP4", (363, 179), 7+7*ramp(opening, opening+6), (71, 41, 143, 83, .91, .21))
    else:
        menus[(363, 97)].show(False)
    back = ramp(674, 698)
    x = 289 - 7*progress
    y = 191 + 68*progress - 38*back
    lens(camera, (x, y), 528-58*progress-32*back, (14-24*progress, 15-12*progress, 3.2-5.3*progress),
         (288-18*progress, 162+154*progress-78*back, 11*progress-10*back), .185)
    blood.pose(t, (305, 239, -211), 710, (-3, 4, 10))
    expose(t, (x, y), 514, .41, 2.4)


def text_view(video):
    start, end = (shots["transcript"], shots["save"]) if video else (shots["ocr"], shots["copy"])
    progress = ramp(start-16, end+14)
    width = (579-203*progress) if video else (518-183*progress)
    x = (277+65*progress) if video else (251+48*progress)
    y = 92+38*progress
    period = keys["period"]
    edited = video and f >= period
    key = "ocr" if not video else "edited" if edited else "transcript"
    blink = .045+.91*(.5+.5*cos(tau*(f-period)/26))**.45
    ui(key, (x+15, 123, 195, 59, 1.08+.28*pulse(period, 2), .096), blink)
    side = -1 if video else 1
    lens(camera, (x, y), width, (side*(10-13*progress), -21+11*progress, side*(-3+3*progress)),
         (302+86*progress if video else 311, 123), .30)
    blood.pose(t, (295, 148, -220), 701, (-8, 0, -6))
    expose(t, (x, y), width, .48, 1.82)


def action_view(save):
    start = shots["save" if save else "copy"]
    progress = ramp(start-9, start+61)
    choose = ramp(874, 887) if save else 0
    press = pulse(keys["saveText" if save else "copyText"], 2.4)
    name = "save" if save and f >= 881 else "copy"
    ui("edited" if save else "ocr", (581, 578, 252, 86, .72, .028))
    actions.place(566, 453, 13-press*3, scale=1-.014*press)
    actions.load(plates/(name+("-pressed" if press > .26 else "")+".png"))
    actions.spot(143+33*progress, 56+41*choose, 192, 34, 1.08+press*.51, .20)
    lens(camera, (548+16*progress, 445+15*choose), 523-59*progress,
         (15-11*progress, 19-9*progress, 3.3-4.9*progress),
         (504+60*progress, 414+41*choose, 13), .216+.1*progress)
    blood.pose(t, (607, 472, -199), 465, (0, -2, 0))
    expose(t, (585, 478), 510, .85, 1.68)



footage = panel("First Light", 480, 270, 11, 1.12, False)
visualizer = new_prop("Waveform")
indicator = emission("Scanning light", (3, .035, .066), 1.21)[0]
playhead = face(visualizer, "Playhead", 1.6, 42, .78, indicator)
caption, cap_light = emission("File label", (.91, .86, .86), .87)
gif_label = new_prop("Result")
center_text(letters(gif_label, "First Light.gif", medium, 19.5, caption, .16, .08, .973), 0, 149, 0)


def waveform():
    # Store only the bar heights for the silent GitHub render. The separate
    # launch mix and the speaker's audio never have to live in the repository.
    energy = json.loads((HERE / "excerpt.json").read_text(encoding="utf-8"))["bars"]
    m, e = emission("Played and unplayed", (1, .95, .92))
    g = m.node_tree
    coordinate = g.nodes.new("ShaderNodeNewGeometry")
    separate = g.nodes.new("ShaderNodeSeparateXYZ")
    g.links.new(coordinate.outputs["Position"], separate.inputs[0])
    played = g.nodes.new("ShaderNodeMath")
    played.operation = "LESS_THAN"
    g.links.new(separate.outputs["X"], played.inputs[0])
    gain = g.nodes.new("ShaderNodeMath")
    gain.operation = "MULTIPLY_ADD"
    gain.inputs[1].default_value = .97
    gain.inputs[2].default_value = .158
    g.links.new(played.outputs[0], gain.inputs[0])
    g.links.new(gain.outputs[0], e.inputs[1])
    points, faces = [], []
    for i, a in enumerate(energy):
        height = 2.2 + 35*a
        x = -183 + 3*i
        start = len(points)
        points.extend(pos(x+u, 137+v-.5*height) for u, v in contour(1.46, height, .72, 4))
        faces.append(tuple(range(start, len(points))))
    bars = mesh("Speech envelope", points, faces, m)
    bars.parent = visualizer
    for name, x in [("00:00", -212), ("00:04", 217)]:
        obj = letters(visualizer, name, mono, 12.3, caption, .06, .02)
        center_text(obj, x, 137, 0)
    return played.inputs[1]


trace = waveform()


def listen():
    i = f-cut["shots"]["listen"]
    u = ramp(685, 812)
    x = -183+375*i/96
    show(visualizer, True)
    playhead.location = pos(x, 116, .1)
    trace.default_value = x*.01
    footage.place(0, -30, 0)
    footage.load(root/"sunrise"/f"{i:04d}.png")
    footage.power.default_value = .9
    cap_light.inputs[1].default_value = .54
    lens(camera, (6-8*u, 10-11*u), 743-85*u, (-19+27*u, 10-13*u, -3+4*u),
         (x*.37, 135-145*u, 0), .24+.15*u)
    blood.pose(t, (0, 61, -99), 974, (-3, 0, 2), True)
    expose(t, (0, 0), 739, .58, .91)


def replay():
    i = (f-cut["shots"]["loop"]) % 96
    u = ramp(1121, 1266)
    finish = ramp(1269, 1298)
    show(gif_label, True)
    cap_light.inputs[1].default_value = 1.04*(1-ramp(1187, 1207))
    footage.place(0, -14+14*u, 0)
    footage.load(root/"loop"/f"{i:04d}.png")
    footage.power.default_value = .99+.32*finish
    lens(camera, (8-4*u, 11-16*u), 746-298*u-24*finish, (15-15*u, -9+9*u, 3-3*u),
         (0, 0, 0), .27+.27*u)
    blood.pose(t, (0, 0, -93), 792, (0, 0, -4))
    expose(t, (0, 0), 730, .68, 1)
    scene.view_settings.exposure = -1.32*(1-ramp(1134, 1152)) - 4.7*ramp(1281, 1295)


logo = panel("OpenCut", 82, 82, 20.5, 1, False)
logo.load(HERE.parent/"raycast"/"assets"/"opencut.png")
wordmark = new_prop("OpenCut for Raycast")
credit = new_prop("Built with Blood")
brand_ink, brand_light = emission("Porcelain letters", (.985, .965, .955), .95)
credit_ink, credit_light = emission("Colophon", (.92, .85, .85), .88)
blood_ink, blood_light = emission("Blood", (1.45, .012, .032), 1.1)


def typeset(parent, a, b, y, gap):
    av, bv = np.array(a.bound_box), np.array(b.bound_box)
    x = av[:, 0].max()-bv[:, 0].min()+gap*.01
    bounds = np.vstack([av, bv+[x, 0, 0]])
    center = (bounds.min(0) + bounds.max(0))*.5
    a.location = pos(0, y) - Vector(center)
    b.location = a.location + Vector((x, 0, 0))


typeset(wordmark, letters(wordmark, "OpenCut", bold, 62, brand_ink, .31, .12, .94),
        letters(wordmark, "for Raycast", italic, 76, brand_ink, .42, .18, 1), 16, 16)
typeset(credit, letters(credit, "Built with", medium, 22, credit_ink, .16, .06, .98),
        letters(credit, "Blood", italic, 32, blood_ink, .22, .09, 1), 84, 7)


def enamel():
    # The octagonal camera aperture is raised off the original app icon.
    metal = finish(material("Black ceramic", (.003, .003, .004), .2, .75), Coat_Weight=.31)
    outer = [(181,107), (107,181), (107,331), (181,405), (331,405), (405,331), (405,181), (331,107)]
    inner = [(182,181), (181,182), (181,330), (182,331), (330,331), (331,330), (331,182), (330,181)]
    points = [pos(x*82/512, y*82/512, z) for z in [0, 3.2] for coords in [outer, inner] for x, y in coords]
    faces = []
    for i in range(8):
        j = (i+1) % 8
        faces.extend([(i, j, 16+j, 16+i), (16+i, 16+j, 24+j, 24+i), (24+i, 24+j, 8+j, 8+i)])
    item = mesh("Aperture", points, faces, metal)
    item.parent = logo.root
    rim = item.modifiers.new("Light catching bevel", "BEVEL")
    rim.width, rim.segments = .0028, 4


enamel()


def end_card():
    u = ramp(1273, 1422)
    rise = ramp(1293, 1316)
    signature = ramp(1353, 1379)
    show(wordmark, True)
    show(credit, True)
    logo.place(0, -86, 0, (-23+29*u, 19-16*u, 3.2-5*u))
    logo.power.default_value = 1.05
    brand_light.inputs[1].default_value = 1.04
    credit_light.inputs[1].default_value = .76*signature
    blood_light.inputs[1].default_value = 1.44*signature
    credit.location = pos(0, 8*(1-signature))
    lens(camera, (0, -7+5*signature), 905-146*u, (-7+8*u, -7+8*u, -1.5+1.6*u),
         (0, -86+110*rise, 83*(1-rise)), .177+.15*rise)
    blood.pose(t, (0, 8, -23), 979, (-3, 1, -3), True)
    expose(t, (0, -12), 869, .73, .94)
    scene.view_settings.exposure = -4.64*(1-rise) - 10.1*ramp(1405, 1431)


last_shot = None


def animate(frame):
    global f, t, last_shot
    f = frame
    t = f/cut["fps"]
    scene.view_settings.exposure = 0
    shot = next(key for key, start in reversed(cut["shots"].items()) if f >= start)
    if shot != last_shot:
        launcher.show(False)
        for pane in panels:
            pane.show(False)
        for obj in props:
            show(obj, False)
        last_shot = shot
    if shot == "launch":
        launch()
    elif shot in titles:
        chapter(shot)
    elif shot == "note":
        paste()
    elif shot in ("picture", "gif", "convert"):
        gif = shot != "picture"
        if f < keys["selectGif" if gif else "selectText"]:
            picker(gif)
        else:
            menus[(363, 179 if gif else 220)].show(False)
            convert_action(gif)
    elif shot == "video":
        transcription_menu()
    elif shot == "listen":
        listen()
    elif shot == "loop":
        replay()
    elif shot == "credits":
        end_card()
    elif shot == "tail":
        f -= cut["frames"]
        t = f/cut["fps"]
        launch()
        scene.view_settings.exposure -= 8*(1-ramp(-10, 0))
    elif shot in ("ocr", "transcript"):
        text_view(shot == "transcript")
    elif shot in ("copy", "save"):
        action_view(shot == "save")
    for bead, (bx, by, _, radius) in blood.beads:
        bead.hide_render = ((radius > 30 and shot not in titles and shot != "credits")
                            or (shot == "listen" and abs(bx) < 251))
    transition = min(titles, key=lambda key: abs(cut["shots"][key]-f))
    mark = cut["shots"][transition]
    dt = f-mark
    veil.pass_lens(camera, dt/(12 if dt < 0 else 21), transition == "videoTitle", -9)
    scene.view_settings.exposure -= 5.8*pulse(mark, 3.64)


render(args, scene, animate)
