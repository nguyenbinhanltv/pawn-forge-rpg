"""Headless Blender asset pipeline for Chủ Tiệm Đóng Thế (Pawn Forge RPG).

Run through `pnpm assets:build`, or directly:

    blender --background --factory-startup --python scripts/blender/build_assets.py -- --out public/assets

It also runs under the PyPI `bpy` module (`python scripts/blender/build_assets.py --out ...`).

Conventions the game relies on
------------------------------
* Everything is authored from code; there are no source .blend files or textures.
* COLOR_0 holds the base colour. TEXCOORD_0.x is an emissive mask (0 = lit, 1 = glowing).
* Every solid carries an inverted hull in near-black, so silhouettes read as inked lines
  without an extra draw call. Back faces are culled (doubleSided = false).
* Units face -Y in Blender, which the glTF exporter turns into +Z.
* `socket_*` empties are attachment points. Node transforms are translation-only, so the
  game can use mesh geometry directly for instancing.
"""

from __future__ import annotations

import argparse
import json
import math
import os
import random
import struct
import sys

import bpy
import bmesh
from mathutils import Matrix, Vector

# --------------------------------------------------------------------------- palette

INK = "#0b0c10"
IVORY = "#efe6d0"
IVORY_SHADE = "#cfc3a6"
JADE = "#2f9f7c"
JADE_DEEP = "#1c6b57"
JADE_GLOW = "#6ff0c0"
OBSIDIAN = "#25222b"
OBSIDIAN_LIGHT = "#3d3745"
CRIMSON = "#b3202c"
CRIMSON_DEEP = "#74141f"
CRIMSON_GLOW = "#ff4a3a"
SKIN = "#d9a983"
SKIN_ASH = "#a08c86"
STEEL = "#aab4bd"
STEEL_DARK = "#5d6871"
IRON = "#3c434b"
BRASS = "#d5a13c"
BRASS_GLOW = "#ffc64d"
INDIGO = "#2b3a67"
INDIGO_LIGHT = "#465993"
WOOD = "#6e4a30"
WOOD_DARK = "#4a3122"
WOOD_PALE = "#94704a"
EMBER = "#ff7a26"
PAPER = "#f0dfb0"
VIOLET = "#7a4bb0"
TAINT = "#a8ff5e"
STONE = "#767c7c"
STONE_DARK = "#525a5e"

RNG = random.Random(20240)


def srgb_to_linear(c: float) -> float:
    return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4


def rgb(hex_colour: str) -> tuple[float, float, float]:
    h = hex_colour.lstrip("#")
    return tuple(srgb_to_linear(int(h[i : i + 2], 16) / 255.0) for i in (0, 2, 4))


def mix(a: str, b: str, t: float) -> tuple[float, float, float]:
    ca, cb = rgb(a), rgb(b)
    return tuple(ca[i] + (cb[i] - ca[i]) * t for i in range(3))


# --------------------------------------------------------------------------- transforms


def T(x=0.0, y=0.0, z=0.0) -> Matrix:
    return Matrix.Translation((x, y, z))


def RX(deg: float) -> Matrix:
    return Matrix.Rotation(math.radians(deg), 4, "X")


def RY(deg: float) -> Matrix:
    return Matrix.Rotation(math.radians(deg), 4, "Y")


def RZ(deg: float) -> Matrix:
    return Matrix.Rotation(math.radians(deg), 4, "Z")


def S(x: float, y: float | None = None, z: float | None = None) -> Matrix:
    return Matrix.Diagonal((x, x if y is None else y, x if z is None else z, 1.0))


# --------------------------------------------------------------------------- primitives
# A primitive is (verts, faces) with outward-facing winding.


def box(sx, sy, sz, taper=1.0, taper_y=None):
    """Box centred on X/Y, sitting on z=0. `taper` scales the top face."""
    ty = taper if taper_y is None else taper_y
    hx, hy = sx / 2, sy / 2
    v = [(-hx, -hy, 0), (hx, -hy, 0), (hx, hy, 0), (-hx, hy, 0)]
    v += [(-hx * taper, -hy * ty, sz), (hx * taper, -hy * ty, sz), (hx * taper, hy * ty, sz), (-hx * taper, hy * ty, sz)]
    f = [(3, 2, 1, 0), (4, 5, 6, 7), (0, 1, 5, 4), (1, 2, 6, 5), (2, 3, 7, 6), (3, 0, 4, 7)]
    return v, f


def lathe(profile, seg=8, phase=0.0):
    """Revolve [(radius, z), ...] (bottom to top) around Z. Radius 0 collapses to a pole."""
    verts, rings = [], []
    for r, z in profile:
        if r <= 1e-6:
            rings.append([len(verts)])
            verts.append((0.0, 0.0, z))
        else:
            ring = []
            for i in range(seg):
                a = 2 * math.pi * (i + phase) / seg
                ring.append(len(verts))
                verts.append((r * math.cos(a), r * math.sin(a), z))
            rings.append(ring)
    faces = []
    for a, b in zip(rings, rings[1:]):
        for i in range(seg):
            j = (i + 1) % seg
            if len(a) == 1 and len(b) == 1:
                continue
            if len(a) == 1:
                faces.append((a[0], b[j], b[i]))
            elif len(b) == 1:
                faces.append((a[i], a[j], b[0]))
            else:
                faces.append((a[i], a[j], b[j], b[i]))
    if len(rings[0]) > 1:
        faces.append(tuple(reversed(rings[0])))
    if len(rings[-1]) > 1:
        faces.append(tuple(rings[-1]))
    return verts, faces


def cyl(r, h, seg=8, r2=None):
    return lathe([(r, 0), (r if r2 is None else r2, h)], seg)


def ball(r, seg=8, rings=5, squash=1.0):
    prof = []
    for i in range(rings + 1):
        a = -math.pi / 2 + math.pi * i / rings
        prof.append((max(0.0, r * math.cos(a)) if 0 < i < rings else 0.0, r * squash * math.sin(a)))
    return lathe(prof, seg)


def ring(r, tube, seg=12, tseg=5):
    """Torus lying in the XY plane."""
    verts, faces = [], []
    for i in range(seg):
        a = 2 * math.pi * i / seg
        for j in range(tseg):
            b = 2 * math.pi * j / tseg
            rr = r + tube * math.cos(b)
            verts.append((rr * math.cos(a), rr * math.sin(a), tube * math.sin(b)))
    for i in range(seg):
        for j in range(tseg):
            ni, nj = (i + 1) % seg, (j + 1) % tseg
            faces.append((i * tseg + j, ni * tseg + j, ni * tseg + nj, i * tseg + nj))
    return verts, faces


def prism(poly, depth, bevel=0.0):
    """Extrude a CCW polygon in XZ along Y (centred). `bevel` pinches the edge for blades."""
    n = len(poly)
    cx = sum(p[0] for p in poly) / n
    cz = sum(p[1] for p in poly) / n
    h = depth / 2
    if bevel <= 0:
        v = [(x, -h, z) for x, z in poly] + [(x, h, z) for x, z in poly]
        f = [tuple(range(n)), tuple(reversed(range(n, 2 * n)))]
        for i in range(n):
            j = (i + 1) % n
            f.append((j, i, i + n, j + n))
        return v, f
    inner = [(x + (cx - x) * bevel, z + (cz - z) * bevel * 0.25) for x, z in poly]
    v = [(x, -h, z) for x, z in inner] + [(x, 0.0, z) for x, z in poly] + [(x, h, z) for x, z in inner]
    f = [tuple(range(n)), tuple(reversed(range(2 * n, 3 * n)))]
    for i in range(n):
        j = (i + 1) % n
        f.append((j, i, i + n, j + n))
        f.append((j + n, i + n, i + 2 * n, j + 2 * n))
    return v, f


def tube(points, radii, seg=6):
    """Swept tube through points; a radius near 0 closes to a tip."""
    pts = [Vector(p) for p in points]
    verts, rings = [], []
    for i, p in enumerate(pts):
        d = (pts[min(i + 1, len(pts) - 1)] - pts[max(i - 1, 0)]).normalized()
        up = Vector((0, 0, 1)) if abs(d.z) < 0.9 else Vector((1, 0, 0))
        s = d.cross(up).normalized()
        u = s.cross(d).normalized()
        r = radii[i] if isinstance(radii, (list, tuple)) else radii
        if r <= 1e-4:
            rings.append([len(verts)])
            verts.append(tuple(p))
        else:
            idx = []
            for k in range(seg):
                a = 2 * math.pi * k / seg
                idx.append(len(verts))
                verts.append(tuple(p + s * (math.cos(a) * r) + u * (math.sin(a) * r)))
            rings.append(idx)
    faces = []
    for a, b in zip(rings, rings[1:]):
        for i in range(seg):
            j = (i + 1) % seg
            if len(a) > 1 and len(b) > 1:
                faces.append((a[i], a[j], b[j], b[i]))
            elif len(a) > 1:
                faces.append((a[i], a[j], b[0]))
            elif len(b) > 1:
                faces.append((a[0], b[j], b[i]))
    if len(rings[0]) > 1:
        faces.append(tuple(reversed(rings[0])))
    if len(rings[-1]) > 1:
        faces.append(tuple(rings[-1]))
    # (side, up, direction) is left-handed here, so flip to face outward.
    return verts, [tuple(reversed(f)) for f in faces]


def sheet(fn, nu, nv, thickness):
    """Closed thin shell from fn(u, v) -> (x, y, z), u and v in [0, 1]. Used for roofs and cloth."""
    top = [Vector(fn(i / nu, j / nv)) for j in range(nv + 1) for i in range(nu + 1)]
    w = nu + 1

    def normal(i, j):
        a = top[j * w + min(i + 1, nu)] - top[j * w + max(i - 1, 0)]
        b = top[min(j + 1, nv) * w + i] - top[max(j - 1, 0) * w + i]
        n = a.cross(b)
        return n.normalized() if n.length > 1e-9 else Vector((0, 0, 1))

    bottom = [top[j * w + i] - normal(i, j) * thickness for j in range(nv + 1) for i in range(nu + 1)]
    n = len(top)
    faces = []
    for j in range(nv):
        for i in range(nu):
            a, b, c, d = j * w + i, j * w + i + 1, (j + 1) * w + i + 1, (j + 1) * w + i
            faces.append((a, b, c, d))
            faces.append((d + n, c + n, b + n, a + n))
    border = [i for i in range(nu + 1)]
    border += [j * w + nu for j in range(1, nv + 1)]
    border += [nv * w + i for i in range(nu - 1, -1, -1)]
    border += [j * w for j in range(nv - 1, 0, -1)]
    for k, a in enumerate(border):
        b = border[(k + 1) % len(border)]
        faces.append((b, a, a + n, b + n))
    return [tuple(v) for v in top + bottom], faces


def rock(r, seed, squash=0.75):
    rr = random.Random(seed)
    bm = bmesh.new()
    bmesh.ops.create_icosphere(bm, subdivisions=1, radius=r)
    for v in bm.verts:
        v.co *= rr.uniform(0.72, 1.18)
        v.co.z = max(v.co.z * squash, -r * 0.35)
    bm.verts.index_update()
    verts = [tuple(v.co) for v in bm.verts]
    faces = [tuple(v.index for v in f.verts) for f in bm.faces]
    bm.free()
    return verts, faces


# --------------------------------------------------------------------------- mesh builder


class Part:
    """Accumulates coloured primitives into one mesh with a single material."""

    def __init__(self, outline=0.03, jitter=0.05):
        self.verts: list[tuple] = []
        self.faces: list[tuple] = []
        self.colours: list[list[tuple]] = []
        self.emissive: list[float] = []
        self.outline = outline
        self.jitter = jitter

    def add(self, prim, colour, xf=None, emit=0.0, outline=None, shade=0.0, paint=None):
        """`shade` darkens towards the bottom; `paint(centre, normal)` overrides colour per face."""
        xf = xf or Matrix.Identity(4)
        verts = [xf @ Vector(v) for v in prim[0]]
        faces = list(prim[1])
        if xf.to_3x3().determinant() < 0:
            faces = [tuple(reversed(f)) for f in faces]
        base = rgb(colour) if isinstance(colour, str) else colour
        zs = [v.z for v in verts]
        z0, z1 = min(zs), max(zs)
        off = len(self.verts)
        self.verts += [tuple(v) for v in verts]
        normals = [Vector((0, 0, 0)) for _ in verts]
        for f in faces:
            p = [verts[i] for i in f]
            n = Vector((0, 0, 0))
            for i in range(len(p)):  # Newell's method copes with n-gons
                a, b = p[i], p[(i + 1) % len(p)]
                n.x += (a.y - b.y) * (a.z + b.z)
                n.y += (a.z - b.z) * (a.x + b.x)
                n.z += (a.x - b.x) * (a.y + b.y)
            n = n.normalized() if n.length > 1e-12 else Vector((0, 0, 1))
            for i in f:
                normals[i] += n
            c = base
            if paint is not None:
                centre = sum(p, Vector((0, 0, 0))) / len(p)
                c = paint(centre, n)
                c = rgb(c) if isinstance(c, str) else c
            k = 1.0 + (RNG.uniform(-self.jitter, self.jitter) if emit == 0 else 0.0)
            corner = []
            for v in p:
                s = 1.0
                if shade and z1 - z0 > 1e-6:
                    s = 1.0 - shade * (1.0 - (v.z - z0) / (z1 - z0))
                corner.append(tuple(min(1.0, ch * k * s) for ch in c))
            self.faces.append(tuple(i + off for i in f))
            self.colours.append(corner)
            self.emissive.append(emit)
        width = self.outline if outline is None else outline
        if width > 0:
            hull = len(self.verts)
            self.verts += [
                tuple(v + (n.normalized() if n.length > 1e-9 else Vector((0, 0, 1))) * width)
                for v, n in zip(verts, normals)
            ]
            ink = rgb(INK)
            for f in faces:
                self.faces.append(tuple(i + hull for i in reversed(f)))
                self.colours.append([ink] * len(f))
                self.emissive.append(0.0)
        return self

    def build(self, name, location=(0, 0, 0), parent=None):
        mesh = bpy.data.meshes.new(name)
        mesh.from_pydata(self.verts, [], self.faces)
        mesh.materials.append(ink_material())
        col = mesh.color_attributes.new(name="Col", type="FLOAT_COLOR", domain="CORNER")
        uv = mesh.uv_layers.new(name="Emissive")
        for poly, colours, emit in zip(mesh.polygons, self.colours, self.emissive):
            poly.use_smooth = False
            for li, c in zip(poly.loop_indices, colours):
                col.data[li].color = (c[0], c[1], c[2], 1.0)
                uv.data[li].uv = (emit, 0.5)
        mesh.color_attributes.active_color = col
        if hasattr(mesh.color_attributes, "render_color_index"):
            mesh.color_attributes.render_color_index = 0
        mesh.validate()
        mesh.update()
        ob = bpy.data.objects.new(name, mesh)
        bpy.context.scene.collection.objects.link(ob)
        ob.location = location
        ob.parent = parent
        return ob


def ink_material():
    mat = bpy.data.materials.get("InkVertexColour")
    if mat:
        return mat
    mat = bpy.data.materials.new("InkVertexColour")
    mat.use_nodes = True
    mat.use_backface_culling = True
    tree = mat.node_tree
    bsdf = next(n for n in tree.nodes if n.type == "BSDF_PRINCIPLED")
    bsdf.inputs["Roughness"].default_value = 1.0
    bsdf.inputs["Metallic"].default_value = 0.0
    attr = tree.nodes.new("ShaderNodeVertexColor")
    attr.layer_name = "Col"
    tree.links.new(attr.outputs["Color"], bsdf.inputs["Base Color"])
    return mat


def empty(name, location=(0, 0, 0), parent=None):
    ob = bpy.data.objects.new(name, None)
    ob.empty_display_size = 0.15
    bpy.context.scene.collection.objects.link(ob)
    ob.location = location
    ob.parent = parent
    return ob


def reset_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    RNG.seed(20240)


# --------------------------------------------------------------------------- weapons_pack.glb


def rental_blade():
    p = Part(outline=0.028)
    blade = [(-0.09, 0.16), (0.10, 0.16), (0.15, 0.7), (0.24, 1.18), (0.16, 1.62), (-0.02, 1.42), (-0.08, 0.9)]
    p.add(prism(blade, 0.09, bevel=0.45), STEEL, shade=0.25)
    p.add(prism([(-0.025, 0.24), (0.025, 0.24), (0.075, 1.12), (0.03, 1.12)], 0.115), BRASS_GLOW, emit=1.0, outline=0)
    p.add(box(0.42, 0.13, 0.08), BRASS, T(0, 0, 0.09))
    p.add(cyl(0.042, 0.34, 6), INDIGO, T(0, 0, -0.24))
    p.add(ring(0.10, 0.028, 8, 4), BRASS, T(0, 0, -0.33) @ RX(90))
    # The pawn ticket that marks it as somebody else's property.
    p.add(prism([(-0.075, -0.7), (0.075, -0.7), (0.075, -0.46), (0, -0.41), (-0.075, -0.46)], 0.025), PAPER, T(0.03, 0, 0) @ RY(8))
    p.add(box(0.07, 0.034, 0.07), CRIMSON, T(-0.055, 0, -0.66) @ RY(8), outline=0)
    ob = p.build("rental_blade")
    empty("rental_blade__grip", (0, 0, -0.08), ob)
    empty("rental_blade__tether", (0, 0, -0.33), ob)


def parry_talisman():
    p = Part(outline=0.026)
    slab = [(-0.24, -0.42), (0.24, -0.42), (0.24, 0.42), (0.12, 0.5), (-0.12, 0.5), (-0.24, 0.42)]
    p.add(prism(slab, 0.06), PAPER, shade=0.2)
    for z, w in ((0.3, 0.28), (0.14, 0.18), (-0.02, 0.3), (-0.2, 0.2)):
        p.add(box(w, 0.085, 0.055), CRIMSON_GLOW, T(0, 0, z), emit=0.85, outline=0)
    p.add(box(0.05, 0.085, 0.62), CRIMSON_GLOW, T(0, 0, -0.26), emit=0.85, outline=0)
    # A crack straight through the seal: this is the faulty bit.
    p.add(prism([(-0.25, -0.12), (-0.05, -0.02), (0.02, -0.12), (0.25, 0.06), (0.25, 0.1), (0.03, -0.05), (-0.05, 0.05), (-0.25, -0.07)], 0.1), INK, outline=0)
    p.add(ring(0.62, 0.035, 14, 4), BRASS, RX(90))
    for k in range(4):
        p.add(box(0.1, 0.1, 0.1), BRASS_GLOW, RY(90 * k + 45) @ T(0, 0, 0.57), emit=0.9, outline=0.015)
    ob = p.build("parry_talisman")
    empty("parry_talisman__grip", (0, 0.06, 0), ob)
    empty("parry_talisman__tether", (0, 0, 0.66), ob)


def collateral_greatshield():
    p = Part(outline=0.034)
    face = [(-0.5, -0.45), (0, -0.82), (0.5, -0.45), (0.56, 0.55), (0.3, 0.78), (-0.3, 0.78), (-0.56, 0.55)]
    p.add(prism(face, 0.16, bevel=0.12), INDIGO, shade=0.3)
    inner = [(x * 0.8, z * 0.8) for x, z in face]
    p.add(prism(inner, 0.2), STEEL_DARK, outline=0.012, shade=0.2)
    # Coin boss with a square hole: the lien.
    p.add(lathe([(0.3, 0), (0.3, 0.05), (0.24, 0.09)], 12), BRASS, T(0, -0.1, 0.05) @ RX(90))
    p.add(box(0.16, 0.16, 0.12), BRASS_GLOW, T(0, -0.09, 0.05) @ RX(90) @ RZ(0), emit=1.0, outline=0)
    for sx in (-1, 1):
        for z in (0.5, -0.32):
            p.add(lathe([(0.055, 0), (0.0, 0.05)], 6), BRASS, T(0.36 * sx, -0.1, z) @ RX(90), outline=0.01)
    for sx in (-1, 1):
        chain = [(0.5 * sx, -0.13, 0.45), (0.28 * sx, -0.17, 0.2), (0.16 * sx, -0.17, 0.09)]
        p.add(tube(chain, 0.035, 5), IRON, outline=0.012)
    p.add(tube([(-0.22, 0.1, 0.12), (-0.22, 0.24, 0.0), (-0.22, 0.1, -0.12)], 0.035, 5), WOOD_DARK, outline=0.012)
    ob = p.build("collateral_greatshield")
    empty("collateral_greatshield__grip", (0, 0.16, 0), ob)
    empty("collateral_greatshield__tether", (0, 0, 0.8), ob)


def tainted_qi_pill():
    p = Part(outline=0.024)
    p.add(lathe([(0.0, -0.3), (0.2, -0.24), (0.27, -0.08), (0.2, 0.08), (0.09, 0.14), (0.15, 0.24), (0.11, 0.36), (0.045, 0.42)], 8), VIOLET, shade=0.35)
    p.add(cyl(0.06, 0.09, 6), WOOD_PALE, T(0, 0, 0.42))
    p.add(ring(0.1, 0.03, 8, 4), CRIMSON, T(0, 0, 0.14))
    p.add(ball(0.17, 8, 5), TAINT, T(0, 0, 0.78), emit=1.0, outline=0.02)
    for k in range(3):
        a = math.radians(120 * k)
        pts = [(0.3 * math.cos(a), 0.3 * math.sin(a), 0.6), (0.26 * math.cos(a + 0.9), 0.26 * math.sin(a + 0.9), 0.84), (0.1 * math.cos(a + 1.8), 0.1 * math.sin(a + 1.8), 1.08)]
        p.add(tube(pts, [0.0, 0.035, 0.0], 4), TAINT, emit=0.8, outline=0)
    ob = p.build("tainted_qi_pill")
    empty("tainted_qi_pill__grip", (0, 0, 0.0), ob)
    empty("tainted_qi_pill__tether", (0, 0, 0.42), ob)


def build_weapons():
    rental_blade()
    parry_talisman()
    collateral_greatshield()
    tainted_qi_pill()


# --------------------------------------------------------------------------- units_factions.glb


def unit_sockets(name, root, arm_r, arm_l, k):
    empty(f"{name}__socket_weapon", (0, -0.04 * k, -0.52 * k), arm_r)
    empty(f"{name}__socket_offhand", (0, -0.06 * k, -0.5 * k), arm_l)
    empty(f"{name}__socket_tether", (0, 0, 1.15 * k), root)
    empty(f"{name}__socket_overhead", (0, 0, 2.35 * k), root)


def righteous(captain: bool):
    name = "righteous_captain" if captain else "righteous_soldier"
    k = 1.38 if captain else 1.0
    o = 0.036
    root = empty(name)
    M = S(k)

    body = Part(outline=o)
    body.add(lathe([(0.45, 0.3), (0.36, 0.62), (0.27, 0.9)], 8), IVORY, M, shade=0.28)
    body.add(lathe([(0.475, 0.27), (0.455, 0.4)], 8), JADE, M)
    body.add(lathe([(0.27, 0.88), (0.34, 1.12), (0.3, 1.32), (0.13, 1.42)], 8), IVORY, M, shade=0.12)
    body.add(lathe([(0.295, 0.86), (0.31, 0.98)], 8), JADE_DEEP, M)
    body.add(box(0.13, 0.05, 0.42, taper=0.8), JADE, M @ T(0, -0.36, 0.45) @ RX(-10), outline=0.015)
    # Crossed collar
    for sx in (-1, 1):
        body.add(box(0.09, 0.05, 0.4), JADE, M @ T(0.13 * sx, -0.3, 1.0) @ RY(-28 * sx) @ RX(6), outline=0.01)
    body.add(ball(0.2, 8, 5), SKIN, M @ T(0, 0, 1.56), outline=0.022)
    if captain:
        # Tall jade crown over a dark topknot, ribbons and a halo of floating swords.
        body.add(lathe([(0.215, 0), (0.2, 0.12), (0.0, 0.2)], 8), OBSIDIAN, M @ T(0, 0.02, 1.6), outline=0.015)
        body.add(lathe([(0.12, 0), (0.16, 0.12), (0.06, 0.38), (0.0, 0.42)], 6), JADE, M @ T(0, 0, 1.76))
        body.add(ball(0.05, 6, 4), JADE_GLOW, M @ T(0, -0.15, 1.86), emit=1.0, outline=0)

        def cape(u, v):
            w = 0.36 + 0.26 * v
            return (w * (1 - 2 * u), 0.24 + 0.36 * v * v + 0.05 * math.sin(u * 9 + v * 3) * v, 1.34 - 1.12 * v)

        body.add(sheet(cape, 5, 4, 0.05), JADE, M, shade=0.45)
        for i in range(7):
            a = math.radians(-78 + 26 * i)
            xf = M @ T(0, 0.42, 1.36) @ RY(math.degrees(a)) @ T(0, 0, 0.62)
            body.add(prism([(-0.05, 0), (0.05, 0), (0.05, 0.42), (0, 0.6), (-0.05, 0.42)], 0.05, bevel=0.4), IVORY, xf, outline=0.02)
            body.add(box(0.03, 0.07, 0.36), JADE_GLOW, xf @ T(0, 0, 0.04), emit=1.0, outline=0)
            body.add(box(0.16, 0.06, 0.05), BRASS, xf @ T(0, 0, -0.05), outline=0.012)
        for sx in (-1, 1):
            body.add(lathe([(0.24, 0), (0.2, 0.1), (0.0, 0.2)], 6), JADE, M @ T(0.33 * sx, 0, 1.24) @ RY(22 * sx))
    else:
        # Nón lá: the wide cone is the whole silhouette at battlefield distance.
        body.add(lathe([(0.5, 0), (0.0, 0.34)], 10), JADE, M @ T(0, 0, 1.64), shade=-0.25)
        body.add(lathe([(0.17, 0), (0.0, 0.13)], 10), IVORY, M @ T(0, 0, 1.875), outline=0.01)

        def tail(u, v):
            w = 0.2 + 0.12 * v
            return (w * (1 - 2 * u), 0.26 + 0.2 * v, 1.24 - 0.7 * v)

        body.add(sheet(tail, 2, 2, 0.04), JADE_DEEP, M, shade=0.3)
    body.build(f"{name}__body", parent=root)

    arms = {}
    for side, sx in (("r", -1), ("l", 1)):
        arm = Part(outline=o * 0.85)
        arm.add(lathe([(0.17, -0.44), (0.1, -0.12), (0.12, 0.05)], 6), IVORY, M, shade=0.2)
        arm.add(lathe([(0.185, -0.47), (0.17, -0.37)], 6), JADE, M, outline=0.015)
        arm.add(ball(0.08, 6, 4), SKIN, M @ T(0, -0.02, -0.52), outline=0.015)
        arms[side] = arm.build(f"{name}__arm_{side}", (0.34 * sx * k, 0, 1.24 * k), root)
    for side, sx in (("r", -1), ("l", 1)):
        leg = Part(outline=o * 0.8)
        leg.add(box(0.17, 0.19, 0.42, taper=1.15), JADE_DEEP, M @ T(0, 0, -0.44))
        leg.add(box(0.19, 0.31, 0.14, taper=0.85), OBSIDIAN, M @ T(0, -0.05, -0.56))
        leg.build(f"{name}__leg_{side}", (0.15 * sx * k, 0, 0.56 * k), root)
    unit_sockets(name, root, arms["r"], arms["l"], k)


def demon(captain: bool):
    name = "demon_captain" if captain else "demon_soldier"
    k = 1.42 if captain else 1.0
    o = 0.036
    root = empty(name)
    M = S(k)

    body = Part(outline=o)
    # Angular lamellar body, wide at the shoulders and hunched forward.
    body.add(box(0.44, 0.32, 0.3, taper=0.95), OBSIDIAN, M @ T(0, 0, 0.58))
    body.add(box(0.46, 0.34, 0.5, taper=1.45, taper_y=1.25), OBSIDIAN_LIGHT, M @ T(0, 0, 0.86) @ RX(8), shade=0.3)
    body.add(box(0.5, 0.38, 0.11), CRIMSON, M @ T(0, 0, 0.82), outline=0.018)
    for i, (sx, w) in enumerate(((-0.2, 0.2), (0, 0.18), (0.2, 0.2))):
        body.add(box(w, 0.06, 0.4, taper=1.15), CRIMSON_DEEP if i != 1 else CRIMSON, M @ T(sx, -0.21, 0.42) @ RX(6), outline=0.018, shade=0.3)
        body.add(box(w, 0.06, 0.4, taper=1.15), OBSIDIAN, M @ T(sx, 0.2, 0.42) @ RX(-6), outline=0.018)
    body.add(prism([(-0.1, 0.0), (0.1, 0.0), (0.0, 0.26)], 0.06), CRIMSON_GLOW, M @ T(0, -0.27, 1.0) @ RX(4), emit=0.7, outline=0.012)
    # Horned helm with a burning visor slit.
    body.add(lathe([(0.2, 0), (0.25, 0.14), (0.2, 0.3), (0.0, 0.4)], 7), OBSIDIAN, M @ T(0, -0.06, 1.38), outline=0.026)
    body.add(box(0.3, 0.08, 0.055), CRIMSON_GLOW, M @ T(0, -0.27, 1.5), emit=1.0, outline=0)
    horn = 1.55 if captain else 1.0
    for sx in (-1, 1):
        pts = [(0.17 * sx, -0.05, 1.62), (0.36 * sx * horn, -0.08, 1.74), (0.42 * sx * horn, -0.12, 1.98 + 0.16 * (horn - 1)), (0.3 * sx * horn, -0.18, 2.18 + 0.36 * (horn - 1))]
        body.add(tube(pts, [0.085, 0.075, 0.05, 0.0], 5), CRIMSON, M, shade=0.45)
    for sx in (-1, 1):
        big = 1.3 if captain else 1.0
        body.add(lathe([(0.23 * big, 0), (0.2 * big, 0.12), (0.0, 0.2)], 5), OBSIDIAN, M @ T(0.4 * sx, 0.0, 1.24) @ RY(26 * sx))
        body.add(lathe([(0.075 * big, 0), (0.0, 0.36 * big)], 5), CRIMSON, M @ T(0.46 * sx, 0.0, 1.36) @ RY(30 * sx), outline=0.022)
        if captain:
            body.add(lathe([(0.07, 0), (0.0, 0.42)], 5), CRIMSON, M @ T(0.56 * sx, 0.06, 1.28) @ RY(62 * sx), outline=0.022)
    if captain:

        def cape(u, v):
            w = 0.42 + 0.2 * v
            ragged = 0.18 * (1 if int(round(u * 6)) % 2 else 0) * (v > 0.95)
            return (w * (1 - 2 * u), 0.26 + 0.42 * v + 0.06 * math.sin(u * 11) * v, 1.36 - 1.12 * v + ragged)

        body.add(sheet(cape, 6, 4, 0.05), CRIMSON, M, shade=0.55)
        for i in range(4):
            xf = M @ T(0, 0.26 + 0.03 * i, 1.42 - 0.2 * i) @ RX(-38 - 14 * i)
            body.add(lathe([(0.08, 0), (0.0, 0.5 - 0.06 * i)], 5), OBSIDIAN_LIGHT, xf, outline=0.02)
            body.add(lathe([(0.04, 0), (0.0, 0.16)], 5), CRIMSON_GLOW, xf @ T(0, 0, 0.36 - 0.05 * i), emit=1.0, outline=0)
    body.build(f"{name}__body", parent=root)

    arms = {}
    for side, sx in (("r", -1), ("l", 1)):
        arm = Part(outline=o * 0.85)
        arm.add(box(0.17, 0.18, 0.3, taper=1.2), OBSIDIAN, M @ T(0, 0, -0.24))
        arm.add(box(0.2, 0.22, 0.26, taper=0.85), CRIMSON_DEEP, M @ T(0, -0.02, -0.46), shade=0.2)
        arm.add(lathe([(0.05, 0), (0.0, 0.2)], 4), CRIMSON, M @ T(0.1 * sx, 0, -0.3) @ RY(100 * sx), outline=0.015)
        arm.add(box(0.14, 0.15, 0.12), SKIN_ASH, M @ T(0, -0.03, -0.57), outline=0.015)
        arms[side] = arm.build(f"{name}__arm_{side}", (0.39 * sx * k, 0, 1.24 * k), root)
    for side, sx in (("r", -1), ("l", 1)):
        leg = Part(outline=o * 0.8)
        leg.add(box(0.19, 0.21, 0.42, taper=1.2), OBSIDIAN, M @ T(0, 0, -0.44))
        leg.add(box(0.21, 0.33, 0.15, taper=0.8), CRIMSON_DEEP, M @ T(0, -0.06, -0.58))
        leg.build(f"{name}__leg_{side}", (0.17 * sx * k, 0, 0.58 * k), root)
    unit_sockets(name, root, arms["r"], arms["l"], k)


def sidearms():
    """What troops fight with before they come to the stall."""
    jian = Part(outline=0.022)
    jian.add(prism([(-0.035, 0.08), (0.035, 0.08), (0.03, 0.78), (0, 0.9), (-0.03, 0.78)], 0.04, bevel=0.4), STEEL)
    jian.add(box(0.2, 0.06, 0.05), JADE, T(0, 0, 0.05), outline=0.012)
    jian.add(cyl(0.028, 0.2, 5), WOOD_DARK, T(0, 0, -0.14), outline=0.012)
    ob = jian.build("righteous_sidearm")
    empty("righteous_sidearm__grip", (0, 0, -0.04), ob)

    cleaver = Part(outline=0.022)
    cleaver.add(prism([(-0.03, 0.06), (0.06, 0.06), (0.17, 0.62), (0.04, 0.74), (-0.03, 0.5)], 0.045, bevel=0.35), STEEL_DARK)
    cleaver.add(box(0.14, 0.07, 0.05), CRIMSON, T(0, 0, 0.03), outline=0.012)
    cleaver.add(cyl(0.032, 0.2, 5), OBSIDIAN, T(0, 0, -0.16), outline=0.012)
    ob = cleaver.build("demon_sidearm")
    empty("demon_sidearm__grip", (0, 0, -0.05), ob)


def build_units():
    righteous(False)
    righteous(True)
    demon(False)
    demon(True)
    sidearms()


# --------------------------------------------------------------------------- salvage_props.glb


def build_salvage():
    p = Part(outline=0.026)
    p.add(prism([(-0.09, 0.0), (0.1, 0.0), (0.13, 0.42), (0.04, 0.34), (0.0, 0.5), (-0.07, 0.36)], 0.07, bevel=0.4), STEEL, T(-0.15, 0, 0.12) @ RY(-68) @ RZ(20))
    p.add(box(0.3, 0.1, 0.07), BRASS, T(-0.15, 0, 0.08) @ RY(-68) @ RZ(20), outline=0.012)
    p.add(prism([(-0.06, 0.0), (0.08, 0.06), (0.1, 0.4), (0.02, 0.56), (-0.05, 0.3)], 0.06, bevel=0.4), STEEL_DARK, T(0.12, -0.16, 0.05) @ RX(78) @ RY(30))
    p.add(prism([(0, 0), (0.12, 0.04), (0.06, 0.18)], 0.05), STEEL, T(0.3, 0.16, 0.04) @ RX(80), outline=0.014)
    p.build("broken_blade")

    p = Part(outline=0.028)
    half = [(-0.42, -0.3), (-0.06, -0.55), (0.02, -0.2), (-0.1, 0.02), (0.06, 0.2), (-0.04, 0.55), (-0.4, 0.42)]
    p.add(prism(half, 0.12, bevel=0.1), INDIGO, T(-0.05, 0, 0.16) @ RX(66) @ RZ(8))
    other = [(0.05, -0.5), (0.4, -0.3), (0.42, 0.36), (0.14, 0.5), (0.2, 0.2), (0.02, 0.0), (0.14, -0.2)]
    p.add(prism(other, 0.12, bevel=0.1), STEEL_DARK, T(0.1, -0.05, 0.1) @ RX(84) @ RZ(-10))
    p.add(lathe([(0.17, 0), (0.17, 0.05), (0.12, 0.08)], 10), BRASS, T(0.05, 0.1, 0.26) @ RX(-20), outline=0.014)
    p.build("cracked_shield")

    p = Part(outline=0.028)
    for i, (x, y, r) in enumerate(((0, 0, 0.3), (0.28, 0.1, 0.2), (-0.24, 0.14, 0.22), (0.06, -0.26, 0.19))):
        p.add(rock(r, 40 + i), STONE_DARK, T(x, y, r * 0.45))
    for i, (x, y, z, a, b) in enumerate(((0.04, 0.0, 0.26, 12, 20), (-0.2, 0.1, 0.16, -34, 0), (0.24, 0.02, 0.14, 36, 40))):
        p.add(lathe([(0.055, 0), (0.07, 0.16), (0.0, 0.3)], 5), EMBER, T(x, y, z) @ RY(a) @ RX(b), emit=0.75, outline=0.014)
    p.build("ore_pile")

    # Runner cart, facing -Y like the units. The load is a separate node so it can grow.
    root = empty("runner_cart")
    p = Part(outline=0.03)
    p.add(box(0.95, 1.35, 0.1), WOOD, T(0, 0.1, 0.42))
    for sx in (-1, 1):
        p.add(box(0.07, 1.35, 0.34, taper=1.0), WOOD_PALE, T(0.47 * sx, 0.1, 0.48) @ RY(9 * sx))
    p.add(box(0.95, 0.07, 0.34), WOOD_PALE, T(0, 0.78, 0.48))
    p.add(box(0.95, 0.07, 0.22), WOOD_PALE, T(0, -0.58, 0.48))
    for sx in (-1, 1):
        p.add(tube([(0.36 * sx, -0.5, 0.5), (0.34 * sx, -1.0, 0.62), (0.3 * sx, -1.4, 0.86)], 0.04, 5), WOOD_DARK)
    p.add(tube([(-0.32, -1.38, 0.86), (0.32, -1.38, 0.86)], 0.035, 5), WOOD_DARK)
    p.add(tube([(0.4, 0.7, 0.7), (0.4, 0.74, 1.75)], 0.03, 5), WOOD_DARK)
    p.add(prism([(0.4, 1.3), (0.4, 1.74), (-0.12, 1.6), (0.02, 1.5), (-0.12, 1.36)], 0.03), INDIGO, T(0, 0.74, 0), outline=0.018)
    p.add(box(0.12, 0.05, 0.12), BRASS_GLOW, T(0.24, 0.74, 1.46), emit=0.8, outline=0)
    p.build("runner_cart__body", parent=root)
    w = Part(outline=0.024)
    w.add(ring(0.31, 0.05, 12, 4), WOOD_DARK, RY(90))
    for a in range(0, 180, 45):
        w.add(box(0.05, 0.05, 0.6), WOOD_PALE, RX(a) @ T(0, 0, -0.3), outline=0.01)
    w.add(cyl(0.08, 0.14, 6), BRASS, RY(90) @ T(0, 0, -0.07), outline=0.014)
    for side, sx in (("r", -1), ("l", 1)):
        w.build(f"runner_cart__wheel_{side}", (0.6 * sx, 0.15, 0.36), root)
    p = Part(outline=0.026)
    for i, (x, y, z, r) in enumerate(((0, 0.1, 0.62, 0.3), (0.2, 0.42, 0.58, 0.22), (-0.2, -0.2, 0.58, 0.22))):
        p.add(rock(r, 70 + i), STONE_DARK, T(x, y, z))
    p.add(prism([(-0.06, 0), (0.07, 0), (0.08, 0.5), (0, 0.6)], 0.05, bevel=0.3), STEEL, T(0.12, 0.1, 0.66) @ RY(34) @ RX(20))
    p.add(prism([(-0.06, 0), (0.07, 0), (0.08, 0.4), (0, 0.5)], 0.05, bevel=0.3), STEEL_DARK, T(-0.16, 0.3, 0.66) @ RY(-28))
    p.build("runner_cart__load", parent=root)
    empty("socket_cart_tether", (0, 0.74, 1.75), root)

    # The runner who pulls it.
    p = Part(outline=0.03)
    p.add(lathe([(0.26, 0.42), (0.2, 0.8), (0.24, 1.1), (0.1, 1.24)], 7), INDIGO, shade=0.3)
    p.add(lathe([(0.23, 0.74), (0.24, 0.84)], 7), BRASS, outline=0.012)
    p.add(ball(0.17, 7, 5), SKIN, T(0, 0, 1.36), outline=0.02)
    p.add(lathe([(0.2, 0), (0.17, 0.1), (0.0, 0.16)], 7), WOOD_PALE, T(0, 0.02, 1.42), outline=0.018)
    p.build("runner_cart__runner", (0, -1.5, 0), root)


# --------------------------------------------------------------------------- stall_forge.glb


def build_stall():
    """Counter and awning face the lane (+Y here, -Z in game). The forge yard stays open to the camera."""
    p = Part(outline=0.04)
    # Wagon bed
    p.add(box(6.2, 3.6, 0.22), WOOD_DARK, T(0, 0, 0.5))
    for i in range(9):
        p.add(box(0.64, 3.7, 0.07), WOOD if i % 2 else WOOD_PALE, T(-2.72 + 0.68 * i, 0, 0.72), outline=0.012)
    # Counter with pigeonhole drawers
    p.add(box(4.9, 0.7, 0.92), WOOD, T(-0.25, 1.25, 0.78), shade=0.25)
    p.add(box(5.2, 0.92, 0.1), WOOD_PALE, T(-0.25, 1.28, 1.7))
    for i in range(8):
        for j in range(2):
            p.add(box(0.48, 0.06, 0.32), WOOD_DARK, T(-2.36 + 0.6 * i, 0.89, 0.86 + 0.4 * j), outline=0.01)
            p.add(box(0.1, 0.08, 0.05), BRASS, T(-2.36 + 0.6 * i, 0.86, 1.0 + 0.4 * j), outline=0)
    # Ledger, abacus and coin stack on the counter
    p.add(box(0.5, 0.36, 0.06), PAPER, T(-1.6, 1.2, 1.81) @ RZ(8), outline=0.015)
    p.add(box(0.56, 0.42, 0.04), CRIMSON_DEEP, T(-1.6, 1.2, 1.79) @ RZ(8), outline=0.015)
    p.add(box(0.62, 0.3, 0.05), WOOD_DARK, T(0.1, 1.2, 1.8) @ RZ(-6), outline=0.012)
    for i in range(5):
        for j in range(3):
            p.add(ball(0.035, 5, 4), BRASS, T(-0.12 + 0.11 * i, 1.12 + 0.08 * j, 1.88), outline=0)
    for i, h in enumerate((0.26, 0.16, 0.34)):
        p.add(cyl(0.085, h, 8), BRASS, T(0.95 + 0.2 * i, 1.24 + 0.04 * (i % 2), 1.8), outline=0.015)
    # Awning posts
    for x in (-2.75, 2.25):
        p.add(box(0.17, 0.17, 3.1), WOOD_DARK, T(x, 1.66, 0.75))
        p.add(box(0.17, 0.17, 3.7), WOOD_DARK, T(x, 0.42, 0.75))
    p.add(box(5.4, 0.14, 0.16), WOOD, T(-0.25, 1.66, 3.55))

    # Curved roof over the counter only, so the camera can look straight into the forge
    def eave(front):
        def fn(u, v):
            x = (u * 2 - 1) * (2.95 + 0.38 * v) * (1 if front else -1)
            lift = 0.42 * abs(u * 2 - 1) ** 4 * v
            span = 1.45 if front else 0.75
            y = 0.95 + (v * span if front else -v * span)
            z = 4.72 - (1.0 if front else 0.62) * (v ** 0.72) + lift
            return (x - 0.25, y, z)

        return fn

    stripes = lambda c, n: INDIGO if int((c.x + 20) / 0.62) % 2 else INDIGO_LIGHT
    # u runs +X on the front slope, so flip it to keep the outer side facing up.
    p.add(sheet(lambda u, v: eave(True)(u, v), 12, 5, 0.09), INDIGO, paint=stripes)
    p.add(sheet(lambda u, v: eave(False)(u, v), 12, 3, 0.09), INDIGO, paint=stripes)
    p.add(tube([(-3.35, 0.95, 4.98), (-3.0, 0.95, 4.78), (0 - 0.25, 0.95, 4.74), (2.5, 0.95, 4.78), (2.85, 0.95, 4.98)], [0.05, 0.1, 0.11, 0.1, 0.05], 6), BRASS)
    # Coin sign: the pawnbroker's mark, square hole and all
    sign = T(-0.25, 0.95, 5.35) @ RX(90)
    p.add(ring(0.5, 0.13, 14, 5), BRASS, sign, outline=0.045)
    for a in range(4):
        p.add(box(0.12, 0.14, 0.36), BRASS, T(-0.25, 0.95, 5.35) @ RY(90 * a) @ T(0.0, 0, 0.2), outline=0.012)
        p.add(box(0.5, 0.16, 0.1), BRASS_GLOW, T(-0.25, 0.95, 5.35) @ RY(90 * a) @ T(0, 0, 0.18), emit=0.9, outline=0)
    # Lanterns: one per client, one for the house
    for x, c in ((-3.1, CRIMSON_GLOW), (2.6, JADE_GLOW)):
        p.add(tube([(x, 2.2, 4.1), (x, 2.2, 3.7)], 0.015, 4), INK, outline=0)
        p.add(lathe([(0.1, 0), (0.22, 0.12), (0.22, 0.3), (0.1, 0.42)], 8), c, T(x, 2.2, 3.28), emit=0.85, outline=0.028)
    # Weapon rack along the left side
    p.add(box(0.12, 2.2, 0.12), WOOD_DARK, T(-2.85, -0.45, 2.0))
    for y in (-1.45, 0.5):
        p.add(box(0.14, 0.14, 1.5), WOOD_DARK, T(-2.85, y, 0.75))
    # Crates and an ingot stack
    p.add(box(0.7, 0.7, 0.62), WOOD_PALE, T(-2.3, -1.25, 0.78) @ RZ(8))
    p.add(box(0.5, 0.5, 0.44), WOOD, T(-2.25, -1.2, 1.41) @ RZ(-14))
    for i in range(3):
        p.add(box(0.5, 0.18, 0.13, taper=0.75), STEEL, T(-1.55, -1.42 + 0.22 * i, 0.78), outline=0.018)
    p.add(box(0.5, 0.18, 0.13, taper=0.75), BRASS, T(-1.55, -1.2, 0.92), outline=0.018)
    # Steps down to the lane
    p.add(box(1.4, 0.5, 0.26), WOOD, T(3.0, 1.9, 0.1) @ RZ(0))
    # Winch mast that every tether runs back to
    p.add(box(0.5, 0.5, 0.5), IRON, T(2.72, -0.2, 0.78))
    p.add(box(0.24, 0.24, 4.6, taper=0.7), WOOD_DARK, T(2.72, -0.2, 1.2))
    p.add(tube([(2.72, -0.2, 5.6), (2.72, 0.3, 5.95), (2.72, 1.0, 6.05), (2.72, 1.55, 5.85)], [0.14, 0.13, 0.11, 0.09], 6), IRON)
    p.add(tube([(2.72, -0.2, 4.3), (2.72, 0.7, 5.95)], 0.055, 5), IRON)
    p.add(ring(0.24, 0.07, 10, 5), BRASS_GLOW, T(2.72, 1.6, 5.55) @ RY(90), emit=1.0, outline=0.035)
    p.build("stall_body")

    wheel = Part(outline=0.04)
    wheel.add(ring(0.62, 0.1, 14, 4), WOOD_DARK, RX(90))
    for a in range(0, 180, 30):
        wheel.add(box(0.09, 0.08, 1.2), WOOD_PALE, RY(a) @ T(0, 0, -0.6), outline=0.012)
    wheel.add(cyl(0.16, 0.3, 8), BRASS, RX(90) @ T(0, 0, -0.15), outline=0.02)
    for i, (x, y) in enumerate(((-2.2, 1.95), (2.2, 1.95), (-2.2, -1.95), (2.2, -1.95))):
        wheel.build(f"stall_wheel_{i}", (x, y, 0.66))

    a = Part(outline=0.032)
    a.add(cyl(0.44, 0.62, 9, r2=0.4), WOOD_DARK)
    a.add(ring(0.44, 0.04, 9, 4), IRON, T(0, 0, 0.42), outline=0.01)
    a.add(box(0.62, 0.4, 0.14, taper=0.7), IRON, T(0, 0, 0.62))
    a.add(box(0.34, 0.28, 0.14), IRON, T(0, 0, 0.76))
    a.add(box(0.95, 0.4, 0.2), STEEL_DARK, T(0, 0, 0.9))
    a.add(lathe([(0.19, 0), (0.0, 0.5)], 6), STEEL_DARK, T(0.46, 0, 1.0) @ RY(90))
    a.add(box(0.6, 0.12, 0.05), EMBER, T(-0.08, 0, 1.1), emit=0.9, outline=0.012)
    anvil = a.build("stall_anvil", (0.35, -0.75, 0.78))
    empty("socket_anvil", (-0.05, 0, 1.16), anvil)

    f = Part(outline=0.045)
    f.add(lathe([(0.92, 0), (0.86, 0.9), (0.62, 1.45), (0.36, 1.75)], 8, phase=0.5), STONE, shade=0.35)
    f.add(lathe([(0.38, 0), (0.3, 1.9), (0.4, 2.0), (0.38, 2.15)], 8, phase=0.5), STONE_DARK, T(0, 0.0, 1.7), shade=0.2)
    f.add(ring(0.9, 0.06, 8, 4), IRON, T(0, 0, 0.75) @ RZ(22.5))
    f.add(ring(0.42, 0.05, 8, 4), BRASS, T(0, 0, 2.7) @ RZ(22.5))
    # Mouth frame, open to the camera side (-Y)
    for sx in (-1, 1):
        f.add(box(0.16, 0.3, 0.72), IRON, T(0.4 * sx, -0.82, 0.14))
    f.add(box(1.0, 0.32, 0.18), IRON, T(0, -0.8, 0.84))
    f.add(box(1.0, 0.5, 0.12), IRON, T(0, -0.92, 0.04))
    # Bellows
    f.add(box(0.5, 0.8, 0.3, taper=0.8), CRIMSON_DEEP, T(-1.12, 0.1, 0.2) @ RY(12))
    f.build("furnace_shell", (1.55, -0.55, 0.78))

    c = Part(outline=0.0, jitter=0)
    c.add(box(0.66, 0.12, 0.68), EMBER, T(0, -0.88, 0.14), emit=1.0)
    c.add(ball(0.24, 7, 4), "#ffd27a", T(0, -0.92, 0.36), emit=1.0)
    c.add(cyl(0.27, 0.06, 8), EMBER, T(0, 0, 3.84), emit=1.0)
    core = c.build("furnace_core", (1.55, -0.55, 0.78))
    empty("socket_furnace", (0, -1.05, 0.5), core)
    empty("socket_chimney", (0, 0, 3.95), core)

    # The merchant, neutral indigo with a brass sash
    m = Part(outline=0.034)
    m.add(lathe([(0.42, 0), (0.33, 0.5), (0.27, 0.8), (0.37, 1.1), (0.33, 1.3), (0.13, 1.4)], 8), INDIGO, shade=0.3)
    m.add(lathe([(0.3, 0.74), (0.31, 0.88)], 8), BRASS, outline=0.015)
    m.add(box(0.44, 0.06, 0.62, taper=0.8), WOOD_PALE, T(0, -0.36, 0.2) @ RX(-9), outline=0.018)
    m.add(ball(0.21, 8, 5), SKIN, T(0, 0, 1.55), outline=0.024)
    m.add(lathe([(0.225, 0), (0.24, 0.12), (0.2, 0.26)], 8), INK, T(0, 0.01, 1.6), outline=0)
    m.add(lathe([(0.32, 0), (0.3, 0.04)], 8), BRASS, T(0, 0.01, 1.68), outline=0.018)
    m.add(tube([(0.3, 0.02, 1.2), (0.44, -0.18, 0.96), (0.26, -0.42, 0.98)], [0.12, 0.1, 0.08], 6), INDIGO_LIGHT)
    merchant = m.build("merchant_body", (0.35, 0.08, 0.78))
    h = Part(outline=0.028)
    h.add(tube([(0, 0, 0), (0, -0.2, -0.18), (0, -0.46, -0.12)], [0.13, 0.11, 0.08], 6), INDIGO_LIGHT)
    h.add(tube([(0, -0.44, -0.24), (0, -0.52, 0.34)], 0.032, 5), WOOD_PALE, outline=0.014)
    h.add(box(0.19, 0.4, 0.18), STEEL_DARK, T(0, -0.53, 0.3) @ RX(8))
    h.build("merchant_arm", (-0.33, 0, 1.2), merchant)

    # Pawn Pylon, deployed in the lane as a truce marker
    y = Part(outline=0.036)
    y.add(lathe([(0.62, 0), (0.5, 0.16), (0.42, 0.24)], 6), STONE_DARK)
    y.add(lathe([(0.3, 0.2), (0.17, 0.6), (0.14, 2.0), (0.24, 2.2)], 6), INDIGO, shade=0.35)
    y.add(ring(0.24, 0.05, 6, 4), BRASS, T(0, 0, 1.0), outline=0.015)
    y.add(ring(0.21, 0.045, 6, 4), BRASS, T(0, 0, 1.6), outline=0.015)
    for i in range(3):
        y.add(tube([(0, 0, 2.1), (0.36 * math.cos(2.094 * i), 0.36 * math.sin(2.094 * i), 2.35), (0.3 * math.cos(2.094 * i), 0.3 * math.sin(2.094 * i), 2.85)], [0.07, 0.06, 0.0], 5), BRASS, outline=0.02)
    pylon = y.build("pawn_pylon")
    g = Part(outline=0.02, jitter=0)
    g.add(lathe([(0.0, -0.36), (0.2, 0.0), (0.0, 0.36)], 6), BRASS_GLOW, emit=1.0)
    g.build("pawn_pylon__crystal", (0, 0, 2.72), pylon)

    for i, (x, yy) in enumerate(((-0.95, -1.2), (-0.95, -0.55), (-0.95, 0.1))):
        empty(f"socket_pylon_{i}", (x, yy, 0.78))
    empty("socket_tether", (2.72, 1.6, 5.55))
    empty("socket_counter", (-0.25, 1.3, 1.95))
    for i in range(4):
        empty(f"socket_rack_{i}", (-2.72, -1.2 + 0.52 * i, 1.55))


# --------------------------------------------------------------------------- arena_lane.glb


def fbm(x, y, seed=0.0):
    total, amp, freq = 0.0, 0.5, 1.0
    for i in range(4):
        total += amp * (math.sin(x * freq * 0.9 + seed + i * 2.1) * math.cos(y * freq * 1.1 - seed * 0.7 + i * 1.3) + 0.35 * math.sin((x + y) * freq * 1.7 + i))
        amp *= 0.5
        freq *= 1.93
    return total


def ground_height(x, y):
    """Dead flat where units, pylons and the cart move; valley walls beyond that."""
    far = max(0.0, y - 11.5)
    side = max(0.0, abs(x) - 31.0)
    near = max(0.0, -y - 21.0)
    h = 0.34 * far**1.16 + 0.12 * side**1.35 + 0.05 * near**1.2
    rough = min(1.0, (far + side + near) / 5.0)
    return h + rough * (1.2 * fbm(x * 0.16, y * 0.16, 1.7) + 0.6 * fbm(x * 0.5, y * 0.5, 4.0))


def build_arena():
    nx, ny = 76, 44
    x0, x1, y0, y1 = -64.0, 64.0, -36.0, 34.0
    jig = random.Random(7)
    verts, faces = [], []
    for j in range(ny + 1):
        for i in range(nx + 1):
            x = x0 + (x1 - x0) * i / nx
            y = y0 + (y1 - y0) * j / ny
            if 0 < i < nx and 0 < j < ny:
                x += jig.uniform(-0.5, 0.5)
                y += jig.uniform(-0.45, 0.45)
            verts.append((x, y, ground_height(x, y)))
    w = nx + 1
    for j in range(ny):
        for i in range(nx):
            a, b, c, d = j * w + i, j * w + i + 1, (j + 1) * w + i + 1, (j + 1) * w + i
            faces += [(a, b, c), (a, c, d)] if (i + j) % 2 else [(a, b, d), (b, c, d)]

    moss, dry, path, scree = "#66705a", "#8a805f", "#a8946c", "#6d7478"

    def paint(c, n):
        lane = max(0.0, 1.0 - abs(c.y - 1.5 - 1.2 * math.sin(c.x * 0.12)) / 7.5)
        apron = max(0.0, 1.0 - math.hypot(c.x * 0.8, c.y + 13) / 8.0)
        t = 0.5 + 0.5 * fbm(c.x * 0.22, c.y * 0.22, 2.0)
        col = mix(moss, dry, max(0.0, min(1.0, t)))
        k = min(1.0, max(lane, apron) * 1.6)
        p = rgb(path)
        col = tuple(col[i] + (p[i] - col[i]) * k for i in range(3))
        if n.z < 0.86 or c.z > 5:
            s = rgb(scree)
            q = min(1.0, (0.9 - n.z) * 4 + max(0.0, c.z - 4) * 0.12)
            q = max(0.0, q)
            col = tuple(col[i] + (s[i] - col[i]) * q for i in range(3))
        # Each sect stains its own end of the valley.
        end = max(0.0, (abs(c.x) - 15) / 20)
        tint = rgb("#4d8a74") if c.x > 0 else rgb("#6b3036")
        e = min(0.5, end * 0.6)
        return tuple(col[i] + (tint[i] - col[i]) * e for i in range(3))

    ground = Part(outline=0, jitter=0.07)
    ground.add((verts, faces), moss, paint=paint)
    ground.build("terrain")

    # Trading lane: worn flagstones from the stall to the front line, and a kerb of ledger stones.
    lane = Part(outline=0.03, jitter=0.12)
    r = random.Random(11)
    for i in range(12):
        y = -9.3 + i * 0.95
        for k in range(3):
            if r.random() < 0.12 and i > 5:
                continue
            x = -1.0 + k * 1.0 + r.uniform(-0.12, 0.12)
            lane.add(box(r.uniform(0.75, 0.92), r.uniform(0.66, 0.8), 0.06, taper=0.93), "#8f8a7a", T(x, y + r.uniform(-0.08, 0.08), -0.01) @ RZ(r.uniform(-9, 9)), outline=0.02)
    for i in range(-5, 6):
        for y in (-7.6, 10.6):
            if i == 0 and y < 0:
                continue
            x = i * 4.6 + r.uniform(-0.5, 0.5)
            hgt = r.uniform(0.5, 0.95)
            lane.add(box(0.42, 0.34, hgt, taper=0.72), STONE, T(x, y + r.uniform(-0.4, 0.4), -0.03) @ RZ(r.uniform(-20, 20)) @ RX(r.uniform(-7, 7)), shade=0.35)
    lane.build("trading_lane")

    props = Part(outline=0.045)
    for i in range(46):
        x = r.uniform(-52, 52)
        y = r.choice([r.uniform(12.5, 25), r.uniform(12.5, 18), r.uniform(-25, -17)])
        if abs(x) < 13 and y < 0:
            x += math.copysign(15, x)
        s = r.uniform(0.6, 2.1) * (1.4 if y > 15 else 1.0)
        props.add(rock(s, 200 + i, 0.8), mix(STONE, STONE_DARK, r.random()), T(x, y, ground_height(x, y) + s * 0.1) @ RZ(r.uniform(0, 360)), shade=0.45)
    for i in range(16):
        side = r.choice([-1, 1])
        x, y = side * r.uniform(25, 33), r.uniform(-14, 10)
        s = r.uniform(0.35, 0.9)
        props.add(rock(s, 300 + i, 0.7), STONE_DARK, T(x, y, ground_height(x, y) + s * 0.05), shade=0.4)
    props.build("props_rocks")

    pines = Part(outline=0.05)
    for i in range(30):
        x = r.uniform(-56, 56)
        y = r.uniform(14, 27) if i < 24 else r.uniform(-24, -18)
        if y < 0:
            x = math.copysign(max(abs(x), 19), x)
        z = ground_height(x, y) - 0.2
        s = r.uniform(0.9, 1.75)
        lean = r.uniform(-9, 9)
        xf = T(x, y, z) @ RY(lean) @ S(s)
        pines.add(tube([(0, 0, 0), (0.12, 0, 1.6), (-0.05, 0, 3.4)], [0.2, 0.15, 0.06], 6), WOOD_DARK, xf)
        # Flat windswept canopies, like the pines in ink landscape scrolls
        for k in range(3):
            a = r.uniform(0, 6.28)
            d = 0.85 - 0.25 * k
            c = xf @ T(d * math.cos(a), d * math.sin(a), 1.9 + 0.75 * k) @ RZ(r.uniform(0, 90))
            pines.add(lathe([(0.0, -0.1), (1.15 - 0.25 * k, 0.05), (0.8 - 0.2 * k, 0.32), (0.0, 0.5)], 7), mix("#2f4a42", "#4b6650", r.random()), c, shade=0.4)
    pines.build("props_pines")

    for side, name in ((1, "righteous"), (-1, "demon")):
        good = side > 0
        main, deep, trim, glow = (IVORY, JADE_DEEP, JADE, JADE_GLOW) if good else (OBSIDIAN, CRIMSON_DEEP, CRIMSON, CRIMSON_GLOW)
        camp = Part(outline=0.055)
        for i, (x, y, s) in enumerate(((31, 7.5, 1.15), (34.5, 1.5, 1.35), (31.5, -6.5, 1.1), (37.5, 8.5, 1.3), (38.5, -4.0, 1.2))):
            xf = T(x * side, y, ground_height(x * side, y) - 0.05) @ S(s)
            if good:
                camp.add(lathe([(1.7, 0), (1.55, 1.1), (0.35, 2.4), (0.0, 2.7)], 8), main, xf, shade=0.25)
                camp.add(lathe([(1.78, 0.95), (1.7, 1.25)], 8), trim, xf, outline=0.03)
            else:
                camp.add(lathe([(1.9, 0), (1.0, 1.4), (0.0, 3.1)], 5), main, xf, shade=0.2)
                for a in range(5):
                    camp.add(lathe([(0.12, 0), (0.0, 1.1)], 4), trim, xf @ RZ(72 * a) @ T(1.5, 0, 0.6) @ RY(38), outline=0.03)
            camp.add(ball(0.16, 6, 4), glow, xf @ T(0, 0, 2.95 if good else 3.25), emit=1.0, outline=0.02)
        # Gate at the edge of the fighting ground
        gx = 27.5 * side
        for y in (-3.2, 5.2):
            camp.add(box(0.5, 0.5, 5.2, taper=0.85), deep, T(gx, y, 0))
            camp.add(ball(0.3, 6, 4), glow, T(gx, y, 5.75), emit=1.0, outline=0.03)
        camp.add(box(0.44, 10.6, 0.42), trim, T(gx, 1, 4.5))
        camp.add(box(0.34, 9.4, 0.28), deep, T(gx, 1, 3.7))
        for i in range(9):
            y = -3.2 + 8.4 * i / 8
            if 0 < i < 8 and not good:
                camp.add(lathe([(0.12, 0), (0.0, 0.9)], 4), trim, T(gx, y, 4.9), outline=0.03)
        camp.build(f"camp_{name}")

        banner = Part(outline=0.045)
        spots = ((21, 10.6, 5.6), (26, 12.0, 6.8), (31.5, 13.5, 7.8), (24.5, -10.5, 4.6), (30.5, -11.5, 5.6))
        for i, (x, y, hgt) in enumerate(spots):
            z = ground_height(x * side, y)
            banner.add(cyl(0.09, hgt, 6, r2=0.06), WOOD_DARK, T(x * side, y, z - 0.2))
            banner.add(ball(0.17, 6, 4), glow, T(x * side, y, z + hgt - 0.1), emit=1.0, outline=0.02)
            banner.add(box(1.7, 0.08, 0.1), WOOD_DARK, T(x * side - 0.75 * side, y, z + hgt - 0.55), outline=0.02)

            def cloth(u, v, x=x, y=y, z=z, hgt=hgt):
                tatter = 0.0
                if v > 0.95 and not good:
                    tatter = 0.7 * (int(round(u * 6)) % 2)
                if v > 0.95 and good:
                    tatter = -0.5 * (1 - abs(2 * u - 1))
                return ((x * side - side * 0.8) + 0.72 * (2 * u - 1), y + 0.14 * math.sin(v * 5 + u * 2 + i), z + hgt - 0.6 - (hgt * 0.56) * v + tatter)

            banner.add(sheet(cloth, 6, 6, 0.05), main if good else CRIMSON, shade=0.35)
            cz = z + hgt - 0.6 - hgt * 0.24
            cx = x * side - side * 0.8
            if good:
                banner.add(ring(0.38, 0.07, 10, 4), trim, T(cx, y, cz) @ RX(90) @ S(1, 1, 4.2), outline=0)
                banner.add(box(0.16, 0.6, 0.7), trim, T(cx, y, cz - 0.35), outline=0)
            else:
                banner.add(prism([(-0.42, 0.42), (-0.16, -0.42), (0.16, -0.42), (0.42, 0.42), (0.1, 0.0), (-0.1, 0.0)], 0.62), OBSIDIAN, T(cx, y, cz), outline=0)
        banner.build(f"banner_{name}")

    # Three receding ridgelines, painted flatter and paler with distance
    ridge = Part(outline=0, jitter=0.02)
    for layer, (y, base, amp, colour, seed) in enumerate(((40, 5, 11, "#4d6068", 1.0), (62, 9, 19, "#5f757d", 5.2), (88, 14, 27, "#778e94", 9.1))):
        n = 44
        half = 90 + layer * 45
        pts = []
        for i in range(n + 1):
            x = -half + 2 * half * i / n
            crag = abs(math.sin(x * 0.045 + seed)) ** 0.7 + 0.45 * abs(math.sin(x * 0.13 + seed * 2)) + 0.18 * abs(math.sin(x * 0.37 + seed))
            pts.append((x, base + amp * crag * 0.62))
        v, f = [], []
        for x, z in pts:
            v += [(x, y, -6), (x, y - 2.5, z * 0.45), (x, y, z)]
        for i in range(n):
            a, b = i * 3, (i + 1) * 3
            f += [(a, b, b + 1, a + 1), (a + 1, b + 1, b + 2, a + 2)]
        ridge.add((v, f), colour, shade=-0.35)
    ridge.build("mountains")

    empty("spawn_righteous", (29, 1, 0))
    empty("spawn_demon", (-29, 1, 0))
    empty("socket_stall", (0, -13, 0))


# --------------------------------------------------------------------------- export and manifest

ASSETS = (
    ("stall_forge", build_stall, "Mobile merchant stall, anvil, furnace core, merchant and Pawn Pylon"),
    ("weapons_pack", build_weapons, "Four pawnable weapons and talismans with grip and tether pivots"),
    ("units_factions", build_units, "Righteous and Demon soldiers and captains, split into animatable limbs"),
    ("salvage_props", build_salvage, "Broken blades, cracked shields, ore piles and the runner cart"),
    ("arena_lane", build_arena, "Valley battlefield, trading lane, sect camps, banners and ridgelines"),
)


def export_glb(path):
    wanted = {
        "filepath": path,
        "export_format": "GLB",
        "export_yup": True,
        "export_apply": False,
        "export_normals": True,
        "export_texcoords": True,
        "export_colors": True,  # Blender < 4.2
        "export_vertex_color": "ACTIVE",  # Blender >= 4.2
        "export_all_vertex_colors": False,
        "export_active_vertex_color_when_no_material": True,
        "export_materials": "EXPORT",
        "export_animations": False,
        "export_skins": False,
        "export_morph": False,
        "export_cameras": False,
        "export_lights": False,
        "export_extras": False,
    }
    known = set(bpy.ops.export_scene.gltf.get_rna_type().properties.keys())
    result = bpy.ops.export_scene.gltf(**{k: v for k, v in wanted.items() if k in known})
    if "FINISHED" not in result:
        raise RuntimeError(f"glTF export failed for {path}: {result}")


def read_glb_json(path):
    with open(path, "rb") as fh:
        magic, _version, _length = struct.unpack("<4sII", fh.read(12))
        if magic != b"glTF":
            raise RuntimeError(f"{path} is not a GLB file")
        size, _kind = struct.unpack("<I4s", fh.read(8))
        return json.loads(fh.read(size))


def describe(path, description):
    """Manifest entry read back from the exported file, so it describes what actually shipped."""
    doc = read_glb_json(path)
    nodes = doc.get("nodes", [])
    parent = {c: i for i, n in enumerate(nodes) for c in n.get("children", [])}

    def world(i):
        pos = [0.0, 0.0, 0.0]
        while i is not None:
            t = nodes[i].get("translation", [0, 0, 0])
            pos = [pos[k] + t[k] for k in range(3)]
            i = parent.get(i)
        return [round(v, 4) for v in pos]

    meshes, sockets, triangles = {}, {}, 0
    for i, node in enumerate(nodes):
        if "rotation" in node or "scale" in node:
            raise RuntimeError(f"{path}: node {node['name']} must be translation-only")
        if "mesh" in node:
            tris = 0
            for prim in doc["meshes"][node["mesh"]]["primitives"]:
                missing = {"POSITION", "NORMAL", "COLOR_0", "TEXCOORD_0"} - set(prim["attributes"])
                if missing:
                    raise RuntimeError(f"{path}: {node['name']} is missing {sorted(missing)}")
                tris += doc["accessors"][prim["indices"]]["count"] // 3
            meshes[node["name"]] = {"triangles": tris, "pivot": world(i)}
            triangles += tris
        elif not node.get("children"):
            sockets[node["name"]] = world(i)
    return {
        "file": os.path.basename(path),
        "description": description,
        "bytes": os.path.getsize(path),
        "triangles": triangles,
        "meshes": dict(sorted(meshes.items())),
        "sockets": dict(sorted(sockets.items())),
    }


def main():
    argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else sys.argv[1:]
    here = os.path.dirname(os.path.abspath(__file__))
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default=os.path.join(here, "..", "..", "public", "assets"))
    ap.add_argument("--only", help="comma-separated asset names; skips writing the manifest")
    args = ap.parse_args(argv)
    out = os.path.abspath(args.out)
    os.makedirs(out, exist_ok=True)
    only = set(args.only.split(",")) if args.only else None

    manifest = {
        "generator": f"Blender {bpy.app.version_string}",
        "script": "scripts/blender/build_assets.py",
        "units": "metres, Y up",
        "vertexLayout": {"COLOR_0": "linear base colour", "TEXCOORD_0.x": "emissive mask"},
        "assets": {},
    }
    for name, build, description in ASSETS:
        if only and name not in only:
            continue
        reset_scene()
        build()
        path = os.path.join(out, f"{name}.glb")
        export_glb(path)
        entry = describe(path, description)
        manifest["assets"][name] = entry
        print(f"[assets] {name}.glb  {entry['triangles']} tris  {entry['bytes'] / 1024:.0f} KiB  {len(entry['meshes'])} meshes  {len(entry['sockets'])} sockets")
    if not only:
        with open(os.path.join(out, "manifest.json"), "w", encoding="utf-8") as fh:
            json.dump(manifest, fh, indent=2, ensure_ascii=False)
            fh.write("\n")
        print("[assets] manifest.json written")


if __name__ == "__main__":
    try:
        main()
    except Exception:
        import traceback

        traceback.print_exc()
        # Blender exits 0 on script errors unless told otherwise.
        sys.exit(1)
