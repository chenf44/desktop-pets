#!/usr/bin/env python3
"""
生成「一片海」的内置素材：六种海洋生物的游动序列帧，以及礁石布景和海星。

全部用 Blender（bpy）程序建模并渲染，不依赖任何外部图片：
  - 身体是沿脊线排布椭圆截面得到的曲面，花纹在 (脊线位置, 截面角度) 空间里用 numpy 画成贴图；
  - 游动 = 每帧按一条行波把顶点侧向（鱼）或上下（虎鲸）偏移，一圈 N 帧首尾相接；
  - 相机是正交 3/4 视角，生物统一朝右，程序里向左游时水平翻转。

用法：
    pip install bpy numpy pillow
    python3 tools/make_sea_assets.py            # 全部
    python3 tools/make_sea_assets.py orca       # 只做某一项：orca / puffer / butterfly / chromis / clownfish / manta / decor / starfish
    python3 tools/make_sea_assets.py --natural  # 六种居民的"自然"长相（swim-natural.png）；后面同样可以跟名字
    python3 tools/make_sea_assets.py --draft    # 低采样快速预览（每种只出 1 帧到 /tmp/sea_draft）
"""
import math
import os
import sys

import bpy
import bmesh
import numpy as np
from mathutils import Vector, noise
from PIL import Image

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SEA_DIR = os.path.join(ROOT, 'sea')
ASSET_DIR = os.path.join(ROOT, 'app', 'src', 'renderer', 'assets')
TMP_DIR = '/tmp/sea_render'
DRAFT = '--draft' in sys.argv
SAMPLES = 12 if DRAFT else 48

CAM_YAW = math.radians(28)  # 相机绕到生物前方的角度：能看到脸，也能看出尾巴的侧向摆动
CAM_PITCH = math.radians(11)
CAM_DIR = Vector((math.sin(CAM_YAW) * math.cos(CAM_PITCH), -math.cos(CAM_YAW) * math.cos(CAM_PITCH), math.sin(CAM_PITCH)))  # 从生物指向相机


# ----------------------------------------------------------------------------
# 小工具
# ----------------------------------------------------------------------------
def sstep(e0, e1, x):
    """平滑阶跃：x 从 e0 到 e1 时由 0 平滑变到 1。"""
    t = np.clip((x - e0) / (e1 - e0), 0.0, 1.0)
    return t * t * (3 - 2 * t)


def mix(a, b, t):
    """按 t 在两种颜色之间插值；t 是与画面同形状的数组。"""
    return a * (1 - t[..., None]) + b * t[..., None]


def rgb(r, g, b):
    return np.array([r, g, b], dtype=np.float64)


def blob(X, Z, cx, cz, rx, rz, rot=0.0, feather=0.12):
    """椭圆色斑的蒙版：中心 1，边缘按 feather 比例柔化到 0。"""
    c, s = math.cos(rot), math.sin(rot)
    dx, dz = X - cx, Z - cz
    u = (dx * c + dz * s) / rx
    v = (-dx * s + dz * c) / rz
    return 1 - sstep(1 - feather, 1 + feather, np.sqrt(u * u + v * v))


def chaikin(points, rounds=2):
    """闭合折线的切角细分：把生硬的角变圆。"""
    pts = [np.array(p, dtype=np.float64) for p in points]
    for _ in range(rounds):
        out = []
        for i, p in enumerate(pts):
            q = pts[(i + 1) % len(pts)]
            out.append(p * 0.75 + q * 0.25)
            out.append(p * 0.25 + q * 0.75)
        pts = out
    return pts


# ----------------------------------------------------------------------------
# 场景
# ----------------------------------------------------------------------------
def new_scene(res_x, res_y, ortho_scale, yaw=CAM_YAW, pitch=CAM_PITCH, target=(0, 0, 0), gain=1.0, studio=False):
    """
    gain：整体光量。朝上的大平面（沙地、海星）受光多，要调低才不会过曝。
    studio：拍生物用的棚拍布光——一块大柔光箱加上明下暗的环境，光滑的身体和眼睛上才有成片的柔和高光。
    """
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.render.engine = 'CYCLES'
    scene.cycles.device = 'CPU'
    scene.cycles.samples = SAMPLES
    scene.cycles.use_denoising = True
    scene.cycles.max_bounces = 4
    scene.render.film_transparent = True
    scene.render.resolution_x = res_x
    scene.render.resolution_y = res_y
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = 'PNG'
    scene.render.image_settings.color_mode = 'RGBA'
    scene.render.use_persistent_data = True
    scene.view_settings.view_transform = 'Standard'

    world = bpy.data.worlds.new('world')
    scene.world = world
    world.use_nodes = True
    bg = world.node_tree.nodes.get('Background')
    bg.inputs['Color'].default_value = (0.72, 0.9, 1.0, 1)  # 偏青的环境光：像在浅水里
    bg.inputs['Strength'].default_value = 0.85 * gain
    if studio:
        # 环境从下到上由深青过渡到白：反射里就有了"天"和"水底"
        tree = world.node_tree
        coord = tree.nodes.new('ShaderNodeTexCoord')
        split = tree.nodes.new('ShaderNodeSeparateXYZ')
        half = tree.nodes.new('ShaderNodeMath')
        half.operation = 'MULTIPLY_ADD'
        half.inputs[1].default_value = 0.5
        half.inputs[2].default_value = 0.5
        ramp = tree.nodes.new('ShaderNodeValToRGB')
        ramp.color_ramp.elements[0].position = 0.2
        ramp.color_ramp.elements[0].color = (0.16, 0.5, 0.6, 1)
        ramp.color_ramp.elements[1].position = 0.92
        ramp.color_ramp.elements[1].color = (1, 1, 1, 1)
        mid = ramp.color_ramp.elements.new(0.55)
        mid.color = (0.66, 0.9, 0.98, 1)
        tree.links.new(coord.outputs['Generated'], split.inputs[0])
        tree.links.new(split.outputs['Z'], half.inputs[0])
        tree.links.new(half.outputs[0], ramp.inputs['Fac'])
        tree.links.new(ramp.outputs['Color'], bg.inputs['Color'])
        bg.inputs['Strength'].default_value = 0.62 * gain

    def sun(name, direction, energy, color, angle=25):
        light = bpy.data.lights.new(name, 'SUN')
        light.energy = energy * gain
        light.color = color
        light.angle = math.radians(angle)
        obj = bpy.data.objects.new(name, light)
        obj.rotation_euler = Vector(direction).to_track_quat('Z', 'Y').to_euler()  # 灯沿自身 -Z 照射
        scene.collection.objects.link(obj)

    if studio:
        box = bpy.data.lights.new('softbox', 'AREA')  # 主光：相机一侧上方的大柔光箱
        box.shape = 'RECTANGLE'
        box.size, box.size_y = 3.4, 2.4
        box.energy = 640 * gain
        box.color = (1.0, 0.98, 0.94)
        box_obj = bpy.data.objects.new('softbox', box)
        offset = Vector((1.6, -3.4, 4.2))
        box_obj.location = Vector(target) + offset
        box_obj.rotation_euler = offset.to_track_quat('Z', 'Y').to_euler()
        scene.collection.objects.link(box_obj)
        sun('key', (0.35, -0.55, 1.0), 0.75, (1.0, 0.97, 0.9))  # 一点直射光：留住清晰的小高光
    else:
        sun('key', (0.35, -0.55, 1.0), 2.7, (1.0, 0.97, 0.9))  # 主光：从上方偏相机一侧
    sun('rim', (-0.6, 0.7, 0.45), 2.3, (0.62, 0.92, 1.0), 40)  # 轮廓光：从背后勾边
    sun('bounce', (0.1, -0.3, -1.0), 0.55, (0.5, 0.95, 0.9), 60)  # 底部补光：肚子不发黑

    cam = bpy.data.cameras.new('cam')
    cam.type = 'ORTHO'
    cam.ortho_scale = ortho_scale
    cam_obj = bpy.data.objects.new('cam', cam)
    direction = Vector((math.sin(yaw) * math.cos(pitch), -math.cos(yaw) * math.cos(pitch), math.sin(pitch)))
    cam_obj.location = Vector(target) + direction * 20
    global CAM_DIR
    CAM_DIR = direction.copy()
    cam_obj.rotation_euler = direction.to_track_quat('Z', 'Y').to_euler()
    scene.collection.objects.link(cam_obj)
    scene.camera = cam_obj
    return scene


def principled(name, color=None, image=None, roughness=0.35, coat=0.3, emission=0.0, subsurface=0.0, rim=0.0, alpha=1.0, image_alpha=False):
    """
    rim：边缘自发光的强度，让轮廓透出一圈本色的亮边；alpha：小于 1 时半透明；
    subsurface：次表面散射，光会渗进表皮一点，像软胶；image_alpha：透明度取自贴图（用于带鳍条的鳍）。
    """
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    tree = mat.node_tree
    bsdf = next(node for node in tree.nodes if node.type == 'BSDF_PRINCIPLED')
    bsdf.inputs['Roughness'].default_value = roughness
    bsdf.inputs['Coat Weight'].default_value = coat
    bsdf.inputs['Coat Roughness'].default_value = 0.12
    if subsurface > 0:
        bsdf.inputs['Subsurface Weight'].default_value = subsurface
        bsdf.inputs['Subsurface Scale'].default_value = 0.06
        bsdf.inputs['Subsurface Radius'].default_value = (1.0, 0.6, 0.4)
    if image is not None:
        tex = tree.nodes.new('ShaderNodeTexImage')
        tex.image = image
        tex.extension = 'EXTEND'
        tree.links.new(tex.outputs['Color'], bsdf.inputs['Base Color'])
    else:
        bsdf.inputs['Base Color'].default_value = (*color, 1)
    if emission > 0:
        bsdf.inputs['Emission Color'].default_value = (*(color if color is not None else (1, 1, 1)), 1)
        bsdf.inputs['Emission Strength'].default_value = emission
    if rim > 0:
        if image is not None:
            tree.links.new(tex.outputs['Color'], bsdf.inputs['Emission Color'])
        else:
            bsdf.inputs['Emission Color'].default_value = (*color, 1)
        facing = tree.nodes.new('ShaderNodeLayerWeight')
        facing.inputs['Blend'].default_value = 0.42
        gain = tree.nodes.new('ShaderNodeMath')
        gain.operation = 'MULTIPLY'
        gain.inputs[1].default_value = rim
        tree.links.new(facing.outputs['Facing'], gain.inputs[0])
        tree.links.new(gain.outputs[0], bsdf.inputs['Emission Strength'])
    if image_alpha:
        tree.links.new(tex.outputs['Alpha'], bsdf.inputs['Alpha'])
    elif alpha < 1:
        bsdf.inputs['Alpha'].default_value = alpha
    return mat


def fin_material(name, base, ray, edge, rays=9, root_alpha=0.97, tip_alpha=0.62):
    """
    带鳍条的鳍：贴图横向是绕鳍根展开的角度（一道道鳍条），纵向是离鳍根的远近（越靠边越透，最外沿一圈 edge 色）。
    """
    size = 256
    axis = (np.arange(size) + 0.5) / size
    U, V = np.meshgrid(axis, axis)
    stripe = (0.5 + 0.5 * np.cos(2 * np.pi * U * rays)) ** 4
    colour = np.broadcast_to(rgb(*base), U.shape + (3,)).copy()
    colour = mix(colour, rgb(*ray), stripe * 0.75 * sstep(0.05, 0.45, V))
    colour = mix(colour, rgb(*edge), sstep(0.8, 0.93, V))
    alpha = root_alpha + (tip_alpha - root_alpha) * sstep(0.15, 0.95, V)
    alpha = np.clip(alpha + stripe * 0.22 + 0.3 * sstep(0.8, 0.93, V), 0, 1)
    rgba = np.concatenate([np.clip(colour, 0, 1), alpha[..., None]], axis=2).astype(np.float32)
    image = bpy.data.images.new(name, width=size, height=size, alpha=True)
    image.alpha_mode = 'STRAIGHT'
    image.pixels.foreach_set(rgba.ravel())
    image.update()
    image.pack()
    return principled(name, image=image, roughness=0.34, coat=0.3, rim=0.2, subsurface=0.1, image_alpha=True)


def add_mesh(name, verts, faces, mat, smooth=True, subsurf=0, solidify=0.0):
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata([tuple(v) for v in verts], [], faces)
    mesh.update()
    if smooth:
        mesh.shade_smooth()
    mesh.materials.append(mat)
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.scene.collection.objects.link(obj)
    if solidify > 0:
        mod = obj.modifiers.new('solid', 'SOLIDIFY')
        mod.thickness = solidify
        mod.offset = 0
    if subsurf > 0:
        mod = obj.modifiers.new('sub', 'SUBSURF')
        mod.levels = subsurf
        mod.render_levels = subsurf
    return obj


# ----------------------------------------------------------------------------
# 身体：沿脊线的椭圆截面曲面
# ----------------------------------------------------------------------------
class Profile:
    """
    身体外形。s 从 0（鼻尖）到 1（尾柄末端），鼻尖在 +X。
    width/top/bottom：截面的半宽、中线以上高度、中线以下深度的最大值；
    peak：最粗处的 s；front/back：鼻端与尾端的收拢指数（越小越圆钝）；
    peduncle：尾柄相对最粗处的比例；boxy：截面的方圆程度（2 = 椭圆）。
    """

    def __init__(self, length, width, top, bottom, peak=0.35, front=0.55, back=1.0, peduncle=0.15, boxy=2.0):
        self.length, self.width, self.top, self.bottom = length, width, top, bottom
        self.peak, self.front, self.back, self.peduncle, self.boxy = peak, front, back, peduncle, boxy

    def envelope(self, s):
        s = np.asarray(s, dtype=np.float64)
        head = np.sin(0.5 * np.pi * np.clip(s / self.peak, 0, 1)) ** self.front
        tail = np.cos(0.5 * np.pi * np.clip((s - self.peak) / (1 - self.peak), 0, 1)) ** self.back
        env = np.where(s < self.peak, head, self.peduncle + (1 - self.peduncle) * tail)
        cap = np.sqrt(np.clip(1 - ((s - 0.93) / 0.07) ** 2, 0, 1))  # 尾柄末端收成圆头
        return np.where(s > 0.93, env * cap, env)

    def x_of(self, s):
        return self.length * (0.5 - np.asarray(s, dtype=np.float64))

    def s_of(self, x):
        return 0.5 - np.asarray(x, dtype=np.float64) / self.length

    def point(self, s, theta):
        """截面角 theta：0 = 远离相机的一侧(+Y)，π/2 = 背，π = 朝相机的一侧(-Y)，3π/2 = 腹。"""
        s = np.asarray(s, dtype=np.float64)
        theta = np.asarray(theta, dtype=np.float64)
        env = self.envelope(s)
        c, sn = np.cos(theta), np.sin(theta)
        e = 2.0 / self.boxy
        y = self.width * env * np.sign(c) * np.abs(c) ** e
        z = np.where(sn >= 0, self.top, self.bottom) * env * np.sign(sn) * np.abs(sn) ** e
        return self.x_of(s) + 0 * theta, y, z

    def top_z(self, s):
        return self.top * self.envelope(s)

    def bottom_z(self, s):
        return -self.bottom * self.envelope(s)


def body_texture(name, profile, paint, size=1024):
    """在 (theta, s) 空间里画花纹。paint(X, Y, Z, S, TH) 返回 sRGB 颜色数组 (H, W, 3)。"""
    theta = (np.arange(size) + 0.5) / size * 2 * np.pi
    s = (np.arange(size) + 0.5) / size
    TH, S = np.meshgrid(theta, s)
    X, Y, Z = profile.point(S, TH)
    colour = np.clip(paint(X, Y, Z, S, TH), 0, 1)
    rgba = np.concatenate([colour, np.ones((size, size, 1))], axis=2).astype(np.float32)
    image = bpy.data.images.new(name, width=size, height=size, alpha=False)
    image.pixels.foreach_set(rgba.ravel())
    image.update()
    image.pack()
    return image


def build_body(name, profile, mat, rings=72, around=48):
    s_values = [(1 - math.cos(math.pi * i / rings)) / 2 for i in range(rings + 1)]  # 两端更密
    verts, faces, uvs = [], [], []
    verts.append((float(profile.x_of(0)), 0, 0))
    for i in range(1, rings):
        for j in range(around):
            x, y, z = profile.point(s_values[i], 2 * math.pi * j / around)
            verts.append((float(x), float(y), float(z)))
    verts.append((float(profile.x_of(1)), 0, 0))
    last = len(verts) - 1

    def ring(i, j):
        return 1 + (i - 1) * around + (j % around)

    for j in range(around):
        u0, u1 = j / around, (j + 1) / around
        faces.append((0, ring(1, j + 1), ring(1, j)))
        uvs.append([((u0 + u1) / 2, 0), (u1, s_values[1]), (u0, s_values[1])])
        faces.append((last, ring(rings - 1, j), ring(rings - 1, j + 1)))
        uvs.append([((u0 + u1) / 2, 1), (u0, s_values[rings - 1]), (u1, s_values[rings - 1])])
    for i in range(1, rings - 1):
        for j in range(around):
            u0, u1 = j / around, (j + 1) / around
            faces.append((ring(i, j), ring(i, j + 1), ring(i + 1, j + 1), ring(i + 1, j)))
            uvs.append([(u0, s_values[i]), (u1, s_values[i]), (u1, s_values[i + 1]), (u0, s_values[i + 1])])
    obj = add_mesh(name, verts, faces, mat, subsurf=1)
    layer = obj.data.uv_layers.new(name='UV')
    flat = [c for face in uvs for corner in face for c in corner]
    layer.data.foreach_set('uv', flat)
    return obj


# ----------------------------------------------------------------------------
# 鳍、眼睛等附件：直接建在身体坐标里，之后和身体一起被行波带动
# ----------------------------------------------------------------------------
class FinShape(list):
    """鳍的轮廓点（身体坐标）；uvs / centre_uv 是给鳍条贴图用的坐标，没有就是 None。"""

    uvs = None
    centre_uv = None


def fin_points(outline, origin=(0, 0, 0), plane='XZ', tilt=0.0, yaw=0.0, mirror_y=False, pivot=None, rounds=2):
    """
    把二维轮廓放进身体坐标。plane='XZ' 是竖直的鳍（背鳍、鱼尾），'XY' 是水平的鳍（虎鲸尾叶）。
    tilt：绕 X 轴外翻的角度；yaw：绕 Z 轴向外张开的角度（都用于胸鳍）。
    pivot：鳍根在轮廓坐标里的位置；给了就按"绕它的角度、离它的远近"生成贴图坐标，鳍条从这里放射出去。
    """
    pts = chaikin(outline, rounds)
    out = FinShape()
    if pivot is not None:
        mid = sum(pts) / len(pts)
        heading = math.atan2(mid[1] - pivot[1], mid[0] - pivot[0])

        def polar(point):
            ang = math.atan2(point[1] - pivot[1], point[0] - pivot[0]) - heading
            ang = (ang + math.pi) % (2 * math.pi) - math.pi
            return ang, math.hypot(point[0] - pivot[0], point[1] - pivot[1])

        raw = [polar(point) for point in pts]
        a0, a1 = min(a for a, _ in raw), max(a for a, _ in raw)
        r0, r1 = min(r for _, r in raw), max(r for _, r in raw)
        norm = lambda a, r: ((a - a0) / max(a1 - a0, 1e-6), (r - r0) / max(r1 - r0, 1e-6))
        out.uvs = [norm(a, r) for a, r in raw]
        out.centre_uv = norm(*polar(mid))
    for a, b in pts:
        p = Vector((a, 0, b)) if plane == 'XZ' else Vector((a, b, 0))
        if tilt:
            c, s = math.cos(tilt), math.sin(tilt)
            p = Vector((p.x, p.y * c - p.z * s, p.y * s + p.z * c))
        if yaw:
            c, s = math.cos(yaw), math.sin(yaw)
            p = Vector((p.x * c - p.y * s, p.x * s + p.y * c, p.z))
        p = p + Vector(origin)
        if mirror_y:
            p.y = -p.y
        out.append(p)
    return out


def build_fin(name, pts, mat, thickness=0.05):
    centre = sum(pts, Vector()) / len(pts)
    verts = [centre] + list(pts)
    n = len(pts)
    faces = [(0, 1 + i, 1 + (i + 1) % n) for i in range(n)]
    obj = add_mesh(name, verts, faces, mat, subsurf=1, solidify=thickness)
    uvs = getattr(pts, 'uvs', None)
    if uvs:
        layer = obj.data.uv_layers.new(name='UV')
        flat = []
        for i in range(n):
            for uv in (pts.centre_uv, uvs[i], uvs[(i + 1) % n]):
                flat += uv
        layer.data.foreach_set('uv', flat)
    return obj


def ridge_outline(profile, s0, s1, height, side='top', lean=0.25, sink=0.06, steps=14):
    """沿背线或腹线的一条长鳍：返回身体坐标 XZ 平面里的轮廓。"""
    sign = 1 if side == 'top' else -1
    edge = profile.top_z if side == 'top' else profile.bottom_z
    outer, inner = [], []
    for k in range(steps + 1):
        t = k / steps
        s = s0 + (s1 - s0) * t
        base = float(edge(s))
        rise = height * math.sin(math.pi * min(1.0, t ** (1 - lean) if lean < 1 else t)) ** 0.7
        outer.append((float(profile.x_of(s)), base + sign * rise))
        inner.append((float(profile.x_of(s)), base - sign * sink))
    return outer + inner[::-1]


def uv_sphere(centre, radius, scale=(1, 1, 1), segments=24, rings=14):
    verts, faces = [Vector((0, 0, 1))], []
    for i in range(1, rings):
        phi = math.pi * i / rings
        for j in range(segments):
            th = 2 * math.pi * j / segments
            verts.append(Vector((math.sin(phi) * math.cos(th), math.sin(phi) * math.sin(th), math.cos(phi))))
    verts.append(Vector((0, 0, -1)))
    last = len(verts) - 1

    def idx(i, j):
        return 1 + (i - 1) * segments + (j % segments)

    for j in range(segments):
        faces.append((0, idx(1, j), idx(1, j + 1)))
        faces.append((last, idx(rings - 1, j + 1), idx(rings - 1, j)))
    for i in range(1, rings - 1):
        for j in range(segments):
            faces.append((idx(i, j), idx(i + 1, j), idx(i + 1, j + 1), idx(i, j + 1)))
    c = Vector(centre)
    return [Vector((v.x * radius * scale[0], v.y * radius * scale[1], v.z * radius * scale[2])) + c for v in verts], faces


def tube(points, radius, segments=8):
    """沿一串点拉出一根两头收细的小管子，用来做嘴线。"""
    verts, faces = [], []
    n = len(points)
    for i, p in enumerate(points):
        tangent = (points[min(i + 1, n - 1)] - points[max(i - 1, 0)]).normalized()
        a = tangent.cross(Vector((0, 0, 1)))
        if a.length < 1e-4:
            a = tangent.cross(Vector((0, 1, 0)))
        a.normalize()
        b = tangent.cross(a)
        r = radius * (0.35 + 0.65 * max(0.0, math.sin(math.pi * i / (n - 1))) ** 0.6)
        for j in range(segments):
            ang = 2 * math.pi * j / segments
            verts.append(p + (a * math.cos(ang) + b * math.sin(ang)) * r)
    for i in range(n - 1):
        for j in range(segments):
            p0 = i * segments + j
            p1 = i * segments + (j + 1) % segments
            faces.append((p0, p1, p1 + segments, p0 + segments))
    faces.append(tuple(range(segments - 1, -1, -1)))
    faces.append(tuple((n - 1) * segments + j for j in range(segments)))
    return verts, faces


class Creature:
    """一只生物的全部部件，以及让它们一起游动的行波。"""

    def __init__(self, profile, axis, amplitude, wave=1.15, power=1.7, flap=None):
        self.profile = profile
        self.axis = axis  # 'y' = 鱼的左右摆尾；'z' = 虎鲸的上下摆尾
        self.amplitude, self.wave, self.power = amplitude, wave, power
        self.flap = flap  # 可选：flap(静止坐标 (N,3), 相位) -> 每个顶点的上下位移；给了就不用行波（蝠鲼扇翅膀）
        self.parts = []  # (obj, rest(N,3), rigid_s 或 None, hinge 或 None)
        self.mats = {}

    def add(self, obj, rigid=False, hinge=None):
        rest = np.array([tuple(v.co) for v in obj.data.vertices], dtype=np.float64)
        rigid_s = float(self.profile.s_of(rest[:, 0].mean())) if rigid else None
        self.parts.append((obj, rest, rigid_s, hinge))
        return obj

    def offset(self, s, phase):
        s = np.clip(np.asarray(s, dtype=np.float64), 0, 1.5)
        return self.amplitude * s ** self.power * np.sin(phase - self.wave * np.pi * s)

    def pose(self, phase):
        for obj, rest, rigid_s, hinge in self.parts:
            co = rest.copy()
            if hinge is not None:
                origin, axis, swing, cycles, lag = hinge
                angle = swing * math.sin(cycles * phase + lag)
                k = np.array(axis, dtype=np.float64)
                k /= np.linalg.norm(k)
                rel = co - np.array(origin)
                c, sn = math.cos(angle), math.sin(angle)
                co = np.array(origin) + rel * c + np.cross(k, rel) * sn + np.outer(rel @ k, k) * (1 - c)
            if self.flap is not None:
                ref = rest if rigid_s is None else np.repeat(rest.mean(axis=0, keepdims=True), len(rest), axis=0)
                co[:, 2] += self.flap(ref, phase)
            else:
                s = self.profile.s_of(rest[:, 0]) if rigid_s is None else rigid_s
                co[:, 1 if self.axis == 'y' else 2] += self.offset(s, phase)
            obj.data.vertices.foreach_set('co', co.ravel())
            obj.data.update()

    def eye(self, s, theta, radius, sink=0.45, pupil=0.66, look=(0.5, 0, 0.08), iris=(0.12, 0.3, 0.6), ring=None):
        """
        在身体表面 (s, theta) 处放一只眼睛；theta 取朝相机一侧的角度，另一侧自动镜像。
        由里到外：眼眶（可选的一圈色边）、眼白、虹膜、瞳孔，再加两点高光。
        """
        white = principled('eye_white', (0.99, 0.99, 0.98), roughness=0.12, coat=1.0)
        black = principled('eye_black', (0.012, 0.015, 0.03), roughness=0.06, coat=1.0)
        iris_mat = principled('eye_iris', iris, roughness=0.15, coat=1.0, rim=0.3)
        ring_mat = principled('eye_ring', ring, roughness=0.3, coat=0.5) if ring is not None else None
        glint = principled('eye_glint', (1, 1, 1), emission=3.0)
        iris_size = min(pupil + 0.11, 0.92)
        pupil_size = pupil * 0.84
        for side in (1, -1):
            x, y, z = (float(v) for v in self.profile.point(s, theta))
            y *= side
            surface = Vector((x, y, z))
            outward = Vector((0, y, z * 0.35)).normalized()
            centre = surface - outward * radius * sink
            gaze = (outward + Vector(look)).normalized()
            pupil_centre = centre + gaze * radius * (1.075 - pupil_size)
            layers = [
                ('white', centre, radius, white),
                ('iris', centre + gaze * radius * (1.035 - iris_size), radius * iris_size, iris_mat),
                ('pupil', pupil_centre, radius * pupil_size, black),
            ]
            if ring_mat is not None:
                layers.insert(0, ('ring', centre - outward * radius * 0.2, radius * 1.09, ring_mat))
            for label, c, r, mat in layers:
                verts, faces = uv_sphere(c, r, segments=32, rings=18)
                self.add(add_mesh(f'eye_{label}_{side}', verts, faces, mat), rigid=True)
            pupil_r = radius * pupil_size
            for toward, r in (((CAM_DIR + Vector((0.12, 0, 0.8))).normalized(), 0.32), ((CAM_DIR + Vector((-0.3, 0, -0.6))).normalized(), 0.14)):
                verts, faces = uv_sphere(pupil_centre + toward * pupil_r * 0.93, pupil_r * r, segments=12, rings=8)
                self.add(add_mesh(f'eye_glint_{side}', verts, faces, glint), rigid=True)

    def eye_natural(self, s, theta, radius, iris=(0.8, 0.62, 0.2), sink=0.62):
        """更像真鱼的眼睛：贴着头的一颗小圆眼，深色瞳孔外一圈虹膜；没有眼白，也没有画上去的高光。"""
        iris_mat = principled('eye_iris_n', iris, roughness=0.18, coat=1.0)
        black = principled('eye_black_n', (0.01, 0.012, 0.02), roughness=0.05, coat=1.0)
        socket = principled('eye_socket_n', tuple(c * 0.22 for c in iris), roughness=0.4, coat=0.3)
        for side in (1, -1):
            x, y, z = (float(v) for v in self.profile.point(s, theta))
            y *= side
            outward = Vector((0, y, z * 0.35)).normalized()
            centre = Vector((x, y, z)) - outward * radius * sink
            for label, c, r, mat in (
                ('socket', centre - outward * radius * 0.14, radius * 1.1, socket),
                ('iris', centre, radius, iris_mat),
                ('pupil', centre + outward * radius * 0.46, radius * 0.6, black),
            ):
                verts, faces = uv_sphere(c, r, segments=24, rings=14)
                self.add(add_mesh(f'eye_{label}_{side}', verts, faces, mat), rigid=True)

    def smile(self, s0, s1, z0, lift, radius, mat, steps=12):
        """两侧各一道嘴线：从 s0 到 s1 沿身体表面走，高度从 z0 起、到嘴角上翘 lift。"""
        prof = self.profile
        for side in (1, -1):
            pts = []
            for i in range(steps + 1):
                t = i / steps
                s = s0 + (s1 - s0) * t
                z = z0 + lift * t * t
                env = float(prof.envelope(s))
                ratio = min(abs(z) / max(prof.bottom * env, 1e-6), 0.98)
                theta = math.pi + math.asin(ratio ** (prof.boxy / 2))  # 朝相机一侧、中线以下的那段截面
                x, y, zz = (float(v) for v in prof.point(s, theta))
                pts.append(Vector((x, y * side * 1.012, zz)))
            verts, faces = tube(pts, radius)
            self.add(add_mesh(f'smile_{side}', verts, faces, mat), rigid=False)


def render_frames(creature, out_png, frames, tag):
    """渲染一圈游动并横向拼成序列帧图。"""
    scene = bpy.context.scene
    os.makedirs(TMP_DIR, exist_ok=True)
    count = 1 if DRAFT else frames
    images = []
    for f in range(count):
        creature.pose(2 * math.pi * f / frames + (1.2 if DRAFT else 0))
        scene.render.filepath = os.path.join(TMP_DIR, f'{tag}_{f:02d}.png')
        bpy.ops.render.render(write_still=True)
        images.append(Image.open(scene.render.filepath).convert('RGBA'))
    if DRAFT:
        os.makedirs('/tmp/sea_draft', exist_ok=True)
        images[0].save(f'/tmp/sea_draft/{tag}.png')
        return
    w, h = images[0].size
    sheet = Image.new('RGBA', (w * count, h), (0, 0, 0, 0))
    for i, image in enumerate(images):
        sheet.paste(image, (i * w, 0))
    os.makedirs(os.path.dirname(out_png), exist_ok=True)
    sheet.save(out_png, optimize=True)
    print(f'[sea-assets] {out_png}  {count} 帧 {w}x{h}')


# ----------------------------------------------------------------------------
# 小虎鲸
# ----------------------------------------------------------------------------
def make_orca():
    new_scene(560, 560, 2.7, target=(-0.1, 0, 0.07), studio=True)
    prof = Profile(length=1.78, width=0.48, top=0.5, bottom=0.45, peak=0.34, front=0.48, back=1.1, peduncle=0.14, boxy=2.2)
    k = prof.length / 2  # 花纹和鳍的前后位置按半身长换算，改身长时不用重调
    navy, white = rgb(0.05, 0.085, 0.2), rgb(0.99, 0.98, 0.96)
    pink, slate = rgb(1.0, 0.52, 0.64), rgb(0.42, 0.54, 0.74)

    def paint(X, Y, Z, S, TH):
        U = X / k
        colour = np.broadcast_to(navy, X.shape + (3,)).copy()
        colour = mix(colour, rgb(0.1, 0.19, 0.4), sstep(0.05, 0.48, Z) * 0.8)  # 背部透出一点蓝
        # 白色下颌与肚皮：前端的分界线就是嘴线，嘴角略微上翘
        line = np.where(U > 0.45, -0.11 + 0.05 * np.exp(-((U - 0.50) / 0.10) ** 2), -0.11 - 0.12 * sstep(0.45, 0.05, U))
        line = line + 0.28 * np.exp(-((U + 0.40) / 0.19) ** 2)  # 身体后段向上卷的白色侧斑
        line = np.where(U < -0.72, -1.0, line)
        belly = 1 - sstep(-0.012, 0.012, Z - line)
        colour = mix(colour, white, belly)
        colour = mix(colour, rgb(0.86, 0.93, 1.0), belly * sstep(-0.2, -0.44, Z) * 0.6)  # 肚皮往下带一点冷色，白得有层次
        colour = mix(colour, white, blob(U, Z, 0.27, 0.22, 0.17, 0.075, rot=0.1))  # 眼后白斑
        saddle = blob(U, np.abs(Y), -0.20, 0.0, 0.2, 0.3) * sstep(0.2, 0.32, Z)  # 背鳍后的灰色鞍斑
        colour = mix(colour, slate, saddle * 0.6)
        colour = mix(colour, pink, blob(U, Z, 0.44, -0.23, 0.12, 0.075, feather=0.65) * 0.9)  # 腮红
        return colour

    skin = principled('orca_skin', image=body_texture('orca_tex', prof, paint), roughness=0.24, coat=0.8, rim=0.4, subsurface=0.1)
    dark = principled('orca_fin', (0.06, 0.1, 0.24), roughness=0.25, coat=0.8, rim=0.5, subsurface=0.15)
    orca = Creature(prof, axis='z', amplitude=0.14, wave=1.0, power=1.6)
    orca.add(build_body('body', prof, skin, rings=96, around=64))

    dorsal_x = float(prof.x_of(0.43))
    dorsal_z = float(prof.top_z(0.43)) - 0.05
    dorsal = [(0.23, 0), (0.14, 0.24), (0.0, 0.4), (-0.13, 0.42), (-0.16, 0.26), (-0.23, 0), (-0.2, -0.08), (0.2, -0.08)]
    orca.add(build_fin('dorsal', fin_points(dorsal, origin=(dorsal_x, 0, dorsal_z)), dark, 0.085))

    half = [(0.16, 0.0), (0.05, 0.13), (-0.08, 0.34), (-0.24, 0.46), (-0.29, 0.38), (-0.2, 0.17), (-0.15, 0.0)]
    fluke = half + [(u, -v) for u, v in half[-2:0:-1]]
    orca.add(build_fin('fluke', fin_points(fluke, origin=(-0.97 * k, 0, 0), plane='XY'), dark, 0.07))

    paddle = [(0.0, 0.03), (0.13, 0.0), (0.11, -0.24), (0.0, -0.38), (-0.14, -0.36), (-0.16, -0.16), (-0.11, 0.03)]
    for side in (1, -1):
        origin = (0.36 * k, 0.33, -0.22)
        pts = fin_points(paddle, origin=origin, tilt=math.radians(58), mirror_y=side < 0)
        hinge = ((origin[0], origin[1] * side, origin[2]), (1, 0, 0), math.radians(14) * side, 1, 0.6)
        orca.add(build_fin(f'flipper_{side}', pts, dark, 0.07), hinge=hinge)

    orca.smile(0.05, 0.19, -0.15, 0.05, 0.013, principled('orca_mouth', (0.05, 0.07, 0.16), roughness=0.5, coat=0))
    orca.eye(s=0.2, theta=math.radians(173), radius=0.15, sink=0.52, pupil=0.74, iris=(0.16, 0.42, 0.85))
    render_frames(orca, os.path.join(SEA_DIR, 'orca', 'swim.png'), 12, 'orca')


# ----------------------------------------------------------------------------
# 河豚（平时 / 受惊鼓起来）
# ----------------------------------------------------------------------------
def make_puffer(puffed=False):
    new_scene(460, 460, 2.5, target=(-0.05, 0, 0), studio=True)
    k = 1.4 if puffed else 1.0
    prof = Profile(
        length=1.22 * (1.12 if puffed else 1), width=0.46 * k * (1.1 if puffed else 1), top=0.47 * k, bottom=0.47 * k,
        peak=0.42, front=0.48, back=0.72 if not puffed else 0.6, peduncle=0.2 / k, boxy=2.1,
    )
    sand, cream = rgb(1.0, 0.72, 0.16), rgb(1.0, 0.98, 0.9)
    brown, pink = rgb(0.76, 0.36, 0.08), rgb(1.0, 0.46, 0.54)
    rng = np.random.default_rng(7)
    spots = [(rng.uniform(0.24, 0.86), rng.uniform(0.14, 0.86) * math.pi, rng.uniform(0.035, 0.06)) for _ in range(30)]

    def paint(X, Y, Z, S, TH):
        colour = np.broadcast_to(sand, X.shape + (3,)).copy()
        colour = mix(colour, rgb(1.0, 0.55, 0.08), sstep(0.12, 0.45 * k, Z) * 0.6)  # 背部偏橙
        mask = np.zeros(X.shape)
        for s, th, r in spots:
            for side in (1, -1):
                px, py, pz = (float(v) for v in prof.point(s, th))
                d = np.sqrt((X - px) ** 2 + (Y - py * side) ** 2 + (Z - pz) ** 2)
                mask = np.maximum(mask, 1 - sstep(r * k * 0.8, r * k * 1.15, d))
        face = sstep(0.4, 0.24, S)  # 脸上不长斑
        colour = mix(colour, brown, mask * (1 - face) * 0.8)
        belly = -0.06 * k + 0.03 * k * np.sin(X * 9)
        under = 1 - sstep(-0.03, 0.03, Z - belly)
        colour = mix(colour, cream, under)
        colour = mix(colour, rgb(1.0, 0.9, 0.78), under * sstep(-0.2 * k, -0.45 * k, Z) * 0.6)  # 肚皮往下偏暖
        cheek_x, _, _ = prof.point(0.3, 0)
        colour = mix(colour, pink, blob(X, Z, float(cheek_x), -0.13 * k, 0.11 * k, 0.075 * k, feather=0.7) * 0.9)
        return colour

    skin = principled('puffer_skin', image=body_texture('puffer_tex', prof, paint), roughness=0.34, coat=0.4, rim=0.12, subsurface=0.12)
    fin_mat = fin_material('puffer_fin', (1.0, 0.82, 0.36), (0.98, 0.56, 0.12), (1.0, 0.95, 0.7), rays=8)
    lip_mat = principled('puffer_lip', (1.0, 0.5, 0.46), roughness=0.3, coat=0.6, subsurface=0.2)
    puffer = Creature(prof, axis='y', amplitude=0.05 if puffed else 0.13, wave=0.9, power=2.2)
    puffer.add(build_body('body', prof, skin, rings=96, around=64))

    tail_x = float(prof.x_of(1)) + 0.04
    tail = [(0.08, 0), (0.0, 0.09), (-0.19, 0.21), (-0.3, 0.16), (-0.26, 0), (-0.3, -0.16), (-0.19, -0.21), (0.0, -0.09)]
    puffer.add(build_fin('tail', fin_points(tail, origin=(tail_x, 0, 0), pivot=(0.1, 0)), fin_mat, 0.04))
    for side, edge in (('top', prof.top_z), ('bottom', prof.bottom_z)):
        sign = 1 if side == 'top' else -1
        lobe = [(0.1, -0.04 * sign), (0.06, 0.1 * sign), (-0.06, 0.16 * sign), (-0.14, 0.12 * sign), (-0.12, -0.04 * sign)]
        origin = (float(prof.x_of(0.8)), 0, float(edge(0.8)))
        puffer.add(build_fin(f'fin_{side}', fin_points(lobe, origin=origin, pivot=(0.02, -0.1 * sign)), fin_mat, 0.04))
    fan = [(0.02, 0.0), (-0.05, 0.12), (-0.2, 0.14), (-0.26, 0.0), (-0.2, -0.14), (-0.05, -0.12)]
    for side in (1, -1):
        x, y, z = (float(v) for v in prof.point(0.52, math.radians(-10)))
        origin = (x, y - 0.03, z)
        pts = fin_points(fan, origin=origin, yaw=math.radians(-58), mirror_y=side < 0, pivot=(0.05, 0))
        hinge = ((origin[0], origin[1] * side, origin[2]), (0, 0, 1), math.radians(24) * side, 2, 0.0)  # 小胸鳍扑扇得快
        puffer.add(build_fin(f'pectoral_{side}', pts, fin_mat, 0.035), hinge=hinge)

    nose = float(prof.x_of(0))
    if puffed:
        verts, faces = uv_sphere((nose - 0.02, 0, -0.08 * k), 0.065, scale=(0.7, 1, 1.15))  # 吓得张成 o 形的嘴
        puffer.add(add_mesh('mouth', verts, faces, principled('mouth', (0.4, 0.1, 0.12), roughness=0.5, coat=0)), rigid=True)
        spikes_v, spikes_f = [], []
        golden = math.pi * (3 - math.sqrt(5))
        total = 150
        for i in range(total):
            zz = 1 - 2 * (i + 0.5) / total
            th = math.atan2(zz, math.cos(golden * i) * math.sqrt(1 - zz * zz))
            s = 0.5 - 0.5 * math.sin(golden * i) * math.sqrt(1 - zz * zz)
            if s < 0.34 or s > 0.9:
                continue  # 脸和尾柄不长刺
            base = Vector([float(v) for v in prof.point(s, th)])
            p1 = Vector([float(v) for v in prof.point(s + 0.01, th)])
            p2 = Vector([float(v) for v in prof.point(s, th + 0.02)])
            normal = (p2 - base).cross(p1 - base).normalized()
            if normal.dot(Vector((0, base.y, base.z))) < 0:
                normal = -normal
            t1 = (p1 - base).normalized()
            t2 = normal.cross(t1)
            start = len(spikes_v)
            for q in range(6):
                ang = 2 * math.pi * q / 6
                spikes_v.append(base - normal * 0.01 + (t1 * math.cos(ang) + t2 * math.sin(ang)) * 0.032)
            spikes_v.append(base + normal * 0.1)
            spikes_f += [(start + q, start + (q + 1) % 6, start + 6) for q in range(6)]
        puffer.add(add_mesh('spikes', spikes_v, spikes_f, principled('spike', (1.0, 0.95, 0.8), roughness=0.4), smooth=False))
    else:
        verts, faces = uv_sphere((nose - 0.03, 0, -0.07), 0.08, scale=(0.8, 1.2, 0.8))  # 嘟起来的小嘴
        puffer.add(add_mesh('lips', verts, faces, lip_mat), rigid=True)
    puffer.eye(
        s=0.165, theta=math.radians(158), radius=0.18 * (1.1 if puffed else 1), sink=0.52,
        pupil=0.4 if puffed else 0.72, iris=(0.86, 0.5, 0.1), ring=(0.82, 0.45, 0.08),
    )
    render_frames(puffer, os.path.join(SEA_DIR, 'puffer', 'puffed.png' if puffed else 'swim.png'), 12, 'puffed' if puffed else 'puffer')


# ----------------------------------------------------------------------------
# 小黄鱼（成群）
# ----------------------------------------------------------------------------
def make_butterfly():
    new_scene(320, 320, 1.95, target=(-0.1, 0, 0), studio=True)
    prof = Profile(length=1.22, width=0.21, top=0.45, bottom=0.45, peak=0.44, front=0.62, back=0.8, peduncle=0.22, boxy=2.0)
    yellow, white, black = rgb(1.0, 0.8, 0.05), rgb(1.0, 0.99, 0.95), rgb(0.06, 0.08, 0.16)
    pink, blue = rgb(1.0, 0.46, 0.5), (0.16, 0.5, 1.0)

    def paint(X, Y, Z, S, TH):
        colour = np.broadcast_to(yellow, X.shape + (3,)).copy()
        colour = mix(colour, rgb(1.0, 0.5, 0.03), sstep(0.08, 0.44, Z) * 0.65)  # 背部偏橙
        colour = mix(colour, rgb(1.0, 0.94, 0.55), sstep(-0.05, -0.42, Z) * 0.6)  # 肚子偏浅
        edge = S + 0.05 * np.cos(Z * 7)  # 白脸的边缘是一道弧线
        colour = mix(colour, rgb(0.96, 0.5, 0.05), (1 - sstep(0.0, 0.03, np.abs(edge - 0.372) - 0.004)) * 0.7)  # 鳃盖：白脸后面一道橙边
        colour = mix(colour, white, sstep(0.36, 0.32, edge))
        colour = mix(colour, white, (1 - sstep(0.0, 0.02, np.abs(S - 0.835) - 0.022)))  # 尾柄前的白环
        colour = mix(colour, black, (1 - sstep(0.0, 0.02, np.abs(S - 0.895) - 0.028)))  # 和黑环
        cheek_x = float(prof.x_of(0.27))
        colour = mix(colour, pink, blob(X, Z, cheek_x, -0.16, 0.085, 0.06, feather=0.7) * 0.9)
        return colour

    skin = principled('fish_skin', image=body_texture('fish_tex', prof, paint), roughness=0.3, coat=0.5, rim=0.12, subsurface=0.12)
    fin_mat = fin_material('fish_fin', (1.0, 0.82, 0.2), (0.98, 0.52, 0.05), blue, rays=10)
    fish = Creature(prof, axis='y', amplitude=0.2, wave=1.1, power=1.8)
    fish.add(build_body('body', prof, skin, rings=96, around=64))
    tail_x = float(prof.x_of(1)) + 0.05
    tail = [(0.08, 0), (0.0, 0.1), (-0.2, 0.25), (-0.3, 0.22), (-0.24, 0), (-0.3, -0.22), (-0.2, -0.25), (0.0, -0.1)]
    fish.add(build_fin('tail', fin_points(tail, origin=(tail_x, 0, 0), pivot=(0.1, 0)), fin_mat, 0.03))
    mid = float(prof.x_of(0.57))
    fish.add(build_fin('dorsal', fin_points(ridge_outline(prof, 0.3, 0.84, 0.15, 'top'), pivot=(mid, -1.0), rounds=1), fin_mat, 0.03))
    mid = float(prof.x_of(0.7))
    fish.add(build_fin('anal', fin_points(ridge_outline(prof, 0.55, 0.84, 0.14, 'bottom'), pivot=(mid, 1.0), rounds=1), fin_mat, 0.03))
    fan = [(0.02, 0.0), (-0.04, 0.08), (-0.15, 0.1), (-0.2, 0.0), (-0.15, -0.1), (-0.04, -0.08)]
    for side in (1, -1):
        x, y, z = (float(v) for v in prof.point(0.42, math.radians(-28)))
        origin = (x, y, z)
        pts = fin_points(fan, origin=origin, yaw=math.radians(-50), mirror_y=side < 0, pivot=(0.05, 0))
        hinge = ((origin[0], origin[1] * side, origin[2]), (0, 0, 1), math.radians(20) * side, 2, 0.5)
        fish.add(build_fin(f'pectoral_{side}', pts, fin_mat, 0.025), hinge=hinge)
    fish.smile(0.03, 0.13, -0.085, 0.05, 0.011, principled('fish_mouth', (0.45, 0.2, 0.1), roughness=0.5, coat=0))
    fish.eye(s=0.19, theta=math.radians(163), radius=0.16, sink=0.5, pupil=0.72, iris=(0.2, 0.2, 0.3), ring=blue)
    render_frames(fish, os.path.join(SEA_DIR, 'butterfly', 'swim.png'), 12, 'butterfly')


# ----------------------------------------------------------------------------
# 小蓝鱼（两条结伴）
# ----------------------------------------------------------------------------
def make_chromis():
    new_scene(320, 320, 2.0, target=(-0.12, 0, 0), studio=True)
    prof = Profile(length=1.26, width=0.19, top=0.34, bottom=0.33, peak=0.4, front=0.58, back=0.95, peduncle=0.2, boxy=2.0)
    azure, cyan, white = rgb(0.06, 0.42, 1.0), rgb(0.25, 0.86, 1.0), rgb(0.97, 1.0, 1.0)
    navy, pink = rgb(0.04, 0.1, 0.42), rgb(1.0, 0.5, 0.62)

    def paint(X, Y, Z, S, TH):
        colour = np.broadcast_to(azure, X.shape + (3,)).copy()
        colour = mix(colour, cyan, sstep(0.12, -0.12, Z) * 0.9)  # 体侧往下由宝蓝过渡到青
        colour = mix(colour, white, sstep(-0.1, -0.27, Z))  # 白肚皮
        back = sstep(0.2, 0.3, Z + 0.06 * np.sin(S * 9))
        colour = mix(colour, navy, back * 0.75)  # 背上一道深蓝
        colour = mix(colour, rgb(0.6, 0.95, 1.0), blob(X, Z, float(prof.x_of(0.45)), 0.06, 0.3, 0.035, feather=0.8) * 0.55)  # 体侧一道亮纹
        colour = mix(colour, navy, (1 - sstep(0.0, 0.02, np.abs(S - 0.9) - 0.03)) * 0.8)  # 尾柄深色环
        cheek_x = float(prof.x_of(0.26))
        colour = mix(colour, pink, blob(X, Z, cheek_x, -0.12, 0.075, 0.05, feather=0.7) * 0.8)
        return colour

    skin = principled('chromis_skin', image=body_texture('chromis_tex', prof, paint), roughness=0.28, coat=0.55, rim=0.12, subsurface=0.1)
    fin_mat = fin_material('chromis_fin', (0.2, 0.62, 1.0), (0.05, 0.25, 0.8), (0.75, 0.97, 1.0), rays=10)
    fish = Creature(prof, axis='y', amplitude=0.21, wave=1.15, power=1.8)
    fish.add(build_body('body', prof, skin, rings=96, around=64))
    tail_x = float(prof.x_of(1)) + 0.05
    # 分叉的燕尾
    fork = [(0.08, 0), (0.0, 0.08), (-0.2, 0.24), (-0.38, 0.3), (-0.3, 0.14), (-0.17, 0), (-0.3, -0.14), (-0.38, -0.3), (-0.2, -0.24), (0.0, -0.08)]
    fish.add(build_fin('tail', fin_points(fork, origin=(tail_x, 0, 0), pivot=(0.1, 0)), fin_mat, 0.03))
    mid = float(prof.x_of(0.55))
    fish.add(build_fin('dorsal', fin_points(ridge_outline(prof, 0.28, 0.82, 0.13, 'top', lean=0.45), pivot=(mid, -1.0), rounds=1), fin_mat, 0.03))
    mid = float(prof.x_of(0.7))
    fish.add(build_fin('anal', fin_points(ridge_outline(prof, 0.56, 0.82, 0.11, 'bottom', lean=0.45), pivot=(mid, 1.0), rounds=1), fin_mat, 0.03))
    fan = [(0.02, 0.0), (-0.04, 0.07), (-0.16, 0.09), (-0.22, 0.0), (-0.16, -0.09), (-0.04, -0.07)]
    for side in (1, -1):
        x, y, z = (float(v) for v in prof.point(0.4, math.radians(-22)))
        origin = (x, y, z)
        pts = fin_points(fan, origin=origin, yaw=math.radians(-48), mirror_y=side < 0, pivot=(0.05, 0))
        hinge = ((origin[0], origin[1] * side, origin[2]), (0, 0, 1), math.radians(22) * side, 2, 0.3)
        fish.add(build_fin(f'pectoral_{side}', pts, fin_mat, 0.025), hinge=hinge)
    fish.smile(0.03, 0.12, -0.07, 0.04, 0.01, principled('chromis_mouth', (0.03, 0.12, 0.4), roughness=0.5, coat=0))
    fish.eye(s=0.19, theta=math.radians(165), radius=0.135, sink=0.5, pupil=0.72, iris=(0.95, 0.72, 0.15), ring=(0.03, 0.14, 0.5))
    render_frames(fish, os.path.join(SEA_DIR, 'chromis', 'swim.png'), 12, 'chromis')


# ----------------------------------------------------------------------------
# 小丑鱼（一对，守着海葵）
# ----------------------------------------------------------------------------
def make_clown():
    new_scene(320, 320, 2.0, target=(-0.12, 0, 0), studio=True)
    prof = Profile(length=1.3, width=0.2, top=0.36, bottom=0.36, peak=0.42, front=0.6, back=0.85, peduncle=0.24, boxy=2.0)
    orange, white, black = rgb(1.0, 0.42, 0.03), rgb(1.0, 0.99, 0.96), rgb(0.05, 0.05, 0.08)

    def paint(X, Y, Z, S, TH):
        colour = np.broadcast_to(orange, X.shape + (3,)).copy()
        colour = mix(colour, rgb(0.93, 0.27, 0.02), sstep(0.08, 0.36, Z) * 0.6)  # 背部偏红
        colour = mix(colour, rgb(1.0, 0.62, 0.2), sstep(-0.05, -0.34, Z) * 0.6)  # 肚子偏浅
        # 三道白带，各镶一圈黑边：头后一道弧形的，身体中间一道往前鼓的，尾柄前一道
        bands = (
            (S - (0.275 + 0.045 * np.cos(Z * 6.5)), 0.036),
            (S - (0.575 - 0.06 * np.exp(-((Z / 0.17) ** 2))), 0.048),
            (S - 0.865, 0.028),
        )
        for offset, half in bands:
            d = np.abs(offset)
            colour = mix(colour, black, 1 - sstep(half + 0.006, half + 0.02, d))
            colour = mix(colour, white, 1 - sstep(half - 0.006, half + 0.004, d))
        cheek_x = float(prof.x_of(0.17))
        colour = mix(colour, rgb(1.0, 0.66, 0.5), blob(X, Z, cheek_x, -0.15, 0.07, 0.05, feather=0.7) * 0.8)
        return colour

    skin = principled('clown_skin', image=body_texture('clown_tex', prof, paint), roughness=0.28, coat=0.55, rim=0.12, subsurface=0.12)
    fin_mat = fin_material('clown_fin', (1.0, 0.5, 0.06), (0.9, 0.28, 0.02), (0.05, 0.05, 0.08), rays=9, tip_alpha=0.8)
    fish = Creature(prof, axis='y', amplitude=0.2, wave=1.1, power=1.8)
    fish.add(build_body('body', prof, skin, rings=96, around=64))
    tail_x = float(prof.x_of(1)) + 0.05
    tail = [(0.08, 0), (0.0, 0.1), (-0.18, 0.23), (-0.3, 0.2), (-0.34, 0), (-0.3, -0.2), (-0.18, -0.23), (0.0, -0.1)]
    fish.add(build_fin('tail', fin_points(tail, origin=(tail_x, 0, 0), pivot=(0.1, 0)), fin_mat, 0.03))
    mid = float(prof.x_of(0.56))
    fish.add(build_fin('dorsal', fin_points(ridge_outline(prof, 0.28, 0.84, 0.14, 'top'), pivot=(mid, -1.0), rounds=1), fin_mat, 0.03))
    mid = float(prof.x_of(0.7))
    fish.add(build_fin('anal', fin_points(ridge_outline(prof, 0.56, 0.84, 0.12, 'bottom'), pivot=(mid, 1.0), rounds=1), fin_mat, 0.03))
    fan = [(0.02, 0.0), (-0.04, 0.08), (-0.16, 0.1), (-0.22, 0.0), (-0.16, -0.1), (-0.04, -0.08)]
    for side in (1, -1):
        x, y, z = (float(v) for v in prof.point(0.4, math.radians(-24)))
        origin = (x, y, z)
        pts = fin_points(fan, origin=origin, yaw=math.radians(-50), mirror_y=side < 0, pivot=(0.05, 0))
        hinge = ((origin[0], origin[1] * side, origin[2]), (0, 0, 1), math.radians(22) * side, 2, 0.4)
        fish.add(build_fin(f'pectoral_{side}', pts, fin_mat, 0.025), hinge=hinge)
    fish.smile(0.03, 0.12, -0.075, 0.045, 0.01, principled('clown_mouth', (0.35, 0.1, 0.02), roughness=0.5, coat=0))
    fish.eye(s=0.17, theta=math.radians(164), radius=0.13, sink=0.5, pupil=0.72, iris=(0.42, 0.2, 0.06), ring=(0.07, 0.05, 0.05))
    render_frames(fish, os.path.join(SEA_DIR, 'clownfish', 'swim.png'), 12, 'clownfish')


# ----------------------------------------------------------------------------
# 小蝠鲼
# ----------------------------------------------------------------------------
class WingProfile(Profile):
    """
    扁平的菱形身体（蝠鲼）：沿脊线的每个截面是一枚很扁的透镜，宽度是翼展；身体中线另外鼓起一道脊。
    span：半翼展；head：头部的半宽；thick：翼的半厚；ridge：中线鼓起的高度。
    """

    def __init__(self, length, span, head, thick, ridge, peak=0.42):
        super().__init__(length, span, thick, thick, peak=peak)
        self.span, self.head, self.thick, self.ridge = span, head, thick, ridge

    def half_span(self, s):
        s = np.asarray(s, dtype=np.float64)
        lead = self.head + (self.span - self.head) * np.sin(0.5 * np.pi * np.clip(s / self.peak, 0, 1)) ** 1.15
        trail = self.span * np.cos(0.5 * np.pi * np.clip((s - self.peak) / (1 - self.peak), 0, 1)) ** 1.7 + 0.05
        width = np.where(s < self.peak, lead, trail)
        width = width * np.sin(0.5 * np.pi * np.clip(s / 0.05, 0, 1)) ** 0.6  # 头前缘收拢
        back = np.sqrt(np.clip(1 - ((s - 0.95) / 0.05) ** 2, 0, 1))
        return np.where(s > 0.95, width * back, width)

    @staticmethod
    def spread(theta):
        """截面上的点往身体中线挤一挤：中间的脊需要更多顶点，翼尖用不着。"""
        return theta + 0.3 * np.sin(2 * theta)

    def point(self, s, theta):
        s = np.asarray(s, dtype=np.float64)
        th = self.spread(np.asarray(theta, dtype=np.float64))
        c, sn = np.cos(th), np.sin(th)
        y = self.half_span(s) * c
        body = np.sin(np.pi * np.clip(s, 0, 1) ** 0.75) ** 0.6
        core = np.exp(-((y / 0.26) ** 2)) * np.sin(np.pi * np.clip(s, 0, 1) ** 0.7) ** 0.8
        bulge = self.ridge * core * np.abs(sn) ** 0.6
        z = self.thick * body * sn + np.where(sn >= 0, bulge, -0.4 * bulge)
        return self.x_of(s) + 0 * th, y, z


def make_manta():
    new_scene(520, 520, 2.55, yaw=math.radians(32), pitch=math.radians(34), target=(-0.26, 0, 0.02), studio=True)
    prof = WingProfile(length=1.5, span=1.0, head=0.3, thick=0.11, ridge=0.14)
    slate, deep, white = rgb(0.13, 0.24, 0.52), rgb(0.05, 0.09, 0.28), rgb(0.98, 0.99, 1.0)
    pale, pink = rgb(0.8, 0.9, 1.0), rgb(1.0, 0.56, 0.68)

    def paint(X, Y, Z, S, TH):
        top = sstep(-0.3, 0.3, np.sin(WingProfile.spread(TH)))
        reach = np.abs(Y) / prof.span
        back = mix(np.broadcast_to(slate, X.shape + (3,)).copy(), deep, sstep(0.25, 1.0, reach) * 0.85)  # 越靠翼尖越深
        back = mix(back, rgb(0.2, 0.36, 0.7), np.exp(-((Y / 0.2) ** 2)) * 0.5)  # 中线的脊偏亮
        # 肩上一对浅色的斜斑
        for side in (1, -1):
            back = mix(back, pale, blob(X, Y * side, 0.2, 0.33, 0.2, 0.075, rot=0.75) * 0.85)
        back = mix(back, pink, blob(X, np.abs(Y), 0.5, 0.3, 0.07, 0.05, feather=0.7) * 0.75)  # 腮红
        belly = mix(np.broadcast_to(white, X.shape + (3,)).copy(), rgb(0.74, 0.82, 0.94), sstep(0.5, 1.0, reach) * 0.6)
        return mix(belly, back, top)

    skin = principled('manta_skin', image=body_texture('manta_tex', prof, paint), roughness=0.36, coat=0.3, rim=0.2, subsurface=0.08)
    dark = principled('manta_fin', (0.08, 0.15, 0.4), roughness=0.36, coat=0.3, rim=0.2)

    def flap(rest, phase):
        reach = np.abs(rest[:, 1]) / prof.span
        lift = 0.3 * reach ** 1.5 * np.sin(phase - 1.3 * reach) - 0.045 * (1 - reach) * np.sin(phase)  # 翼尖扇得大，身体反向微微起伏
        behind = np.clip(-0.74 - rest[:, 0], 0, None)  # 尾巴：越往后摆得越大
        return lift + 0.07 * behind * np.sin(phase - 3.0 * behind)

    manta = Creature(prof, axis='z', amplitude=0, flap=flap)
    manta.add(build_body('body', prof, skin, rings=96, around=96))

    tail_pts = [Vector((-0.72 - 0.85 * t, 0, 0.0 - 0.03 * t)) for t in np.linspace(0, 1, 14)]
    verts, faces = tube(tail_pts, 0.022)
    manta.add(add_mesh('tail', verts, faces, dark))

    # 头前的一对头鳍
    horn = [(-0.04, 0.05), (0.12, 0.05), (0.24, 0.0), (0.26, -0.07), (0.16, -0.12), (0.02, -0.08), (-0.05, -0.02)]
    front = float(prof.x_of(0.03))
    for side in (1, -1):
        pts = fin_points(horn, origin=(front, 0.2, -0.02), yaw=math.radians(14), mirror_y=side < 0)
        manta.add(build_fin(f'horn_{side}', pts, dark, 0.05))

    # 嘴：头前缘上一道弧线
    mouth = []
    for i in range(13):
        theta = math.radians(40 + 100 * i / 12)
        x, y, z = (float(v) for v in prof.point(0.018, theta))
        mouth.append(Vector((x + 0.006, y, z + 0.004)))
    verts, faces = tube(mouth, 0.012)
    manta.add(add_mesh('mouth', verts, faces, principled('manta_mouth', (0.04, 0.06, 0.16), roughness=0.5, coat=0)))

    manta.eye(s=0.085, theta=math.radians(168), radius=0.11, sink=0.4, pupil=0.74, look=(0.45, 0, 0.5), iris=(0.2, 0.5, 0.9))
    render_frames(manta, os.path.join(SEA_DIR, 'manta', 'swim.png'), 12, 'manta')


# ----------------------------------------------------------------------------
# "自然"长相：同样的六种居民，换成更接近真鱼的身形、配色和眼睛
# （小眼睛、没有腮红和嘴线、细鳞纹、不那么亮的表皮）。输出 swim-natural.png，和软萌版并排放着，应用里可切换。
# 取景时让身长占画面的比例和软萌版一致，所以两套长相在海里一样大。
# ----------------------------------------------------------------------------
def scales(S, TH, along=44, around=30, start=0.24, end=0.9):
    """鳞片的纹路：交错排列的一道道小弧线（弧口朝尾）。返回 0~1，1 是纹路上。头和尾柄不画。"""
    u = S * along
    v = TH / (2 * np.pi) * around + 0.5 * (np.floor(u) % 2)
    fu, fv = u % 1, v % 1
    line = 1 - sstep(0.025, 0.08, np.abs(np.hypot(fu, fv - 0.5) - 0.72))
    return line * sstep(start, start + 0.08, S) * sstep(end, end - 0.06, S)


def gill(S, Z, at=0.27):
    """鳃盖后缘的一道弧。"""
    return 1 - sstep(0.0, 0.012, np.abs(S - (at + 0.04 * np.cos(Z * 7))) - 0.003)


def natural_skin(name, prof, paint, coat=0.25):
    return principled(name, image=body_texture(name + '_tex', prof, paint), roughness=0.4, coat=coat, subsurface=0.08)


def add_fins(fish, prof, mat, tail, dorsal=None, anal=None, pectoral=None, thickness=0.028):
    """鱼的常规一套鳍。dorsal / anal：(起点 s, 终点 s, 高度, 后倾)；pectoral：(s, 截面角度, 大小, 扑扇角度)。"""
    tail_x = float(prof.x_of(1)) + 0.05
    fish.add(build_fin('tail', fin_points(tail, origin=(tail_x, 0, 0), pivot=(0.1, 0)), mat, thickness))
    for name, spec, side in (('dorsal', dorsal, 'top'), ('anal', anal, 'bottom')):
        if spec is None:
            continue
        s0, s1, height, lean = spec
        mid = float(prof.x_of((s0 + s1) / 2))
        outline = ridge_outline(prof, s0, s1, height, side, lean=lean)
        fish.add(build_fin(name, fin_points(outline, pivot=(mid, -1.0 if side == 'top' else 1.0), rounds=1), mat, thickness))
    if pectoral:
        s, theta_deg, scale, swing = pectoral
        fan = [(0.02 * scale, 0.0), (-0.04 * scale, 0.08 * scale), (-0.16 * scale, 0.1 * scale), (-0.22 * scale, 0.0), (-0.16 * scale, -0.1 * scale), (-0.04 * scale, -0.08 * scale)]
        for side in (1, -1):
            x, y, z = (float(v) for v in prof.point(s, math.radians(theta_deg)))
            pts = fin_points(fan, origin=(x, y, z), yaw=math.radians(-50), mirror_y=side < 0, pivot=(0.05 * scale, 0))
            hinge = ((x, y * side, z), (0, 0, 1), math.radians(swing) * side, 2, 0.4)
            fish.add(build_fin(f'pectoral_{side}', pts, mat, thickness * 0.85), hinge=hinge)


def make_orca_natural():
    new_scene(560, 560, 3.45, target=(-0.12, 0, 0.1), studio=True)
    prof = Profile(length=2.3, width=0.33, top=0.4, bottom=0.36, peak=0.3, front=0.72, back=1.2, peduncle=0.11, boxy=2.1)
    k = prof.length / 2
    black, white, grey = rgb(0.02, 0.024, 0.035), rgb(0.95, 0.95, 0.93), rgb(0.4, 0.43, 0.47)

    def paint(X, Y, Z, S, TH):
        U = X / k
        colour = np.broadcast_to(black, X.shape + (3,)).copy()
        colour = mix(colour, rgb(0.05, 0.06, 0.085), sstep(0.1, 0.38, Z) * 0.7)
        line = np.where(U > 0.5, -0.09 + 0.02 * np.exp(-((U - 0.55) / 0.1) ** 2), -0.09 - 0.1 * sstep(0.5, 0.1, U))
        line = line + 0.22 * np.exp(-((U + 0.42) / 0.17) ** 2)  # 后段向上卷的白色侧斑
        line = np.where(U < -0.74, -1.0, line)
        colour = mix(colour, white, 1 - sstep(-0.01, 0.01, Z - line))
        colour = mix(colour, white, blob(U, Z, 0.5, 0.13, 0.1, 0.045, rot=0.06, feather=0.08))  # 眼后白斑
        saddle = blob(U, np.abs(Y), -0.2, 0.0, 0.17, 0.26) * sstep(0.17, 0.27, Z)
        return mix(colour, grey, saddle * 0.6)

    skin = natural_skin('orca_n', prof, paint, coat=0.6)
    dark = principled('orca_n_fin', (0.025, 0.03, 0.045), roughness=0.3, coat=0.6)
    orca = Creature(prof, axis='z', amplitude=0.13, wave=1.0, power=1.6)
    orca.add(build_body('body', prof, skin, rings=96, around=64))
    dorsal_x, dorsal_z = float(prof.x_of(0.42)), float(prof.top_z(0.42)) - 0.05
    dorsal = [(0.2, 0), (0.11, 0.3), (-0.01, 0.56), (-0.1, 0.6), (-0.14, 0.34), (-0.22, 0), (-0.2, -0.08), (0.2, -0.08)]
    orca.add(build_fin('dorsal', fin_points(dorsal, origin=(dorsal_x, 0, dorsal_z)), dark, 0.06))
    half = [(0.16, 0.0), (0.05, 0.13), (-0.08, 0.36), (-0.25, 0.5), (-0.3, 0.42), (-0.2, 0.18), (-0.15, 0.0)]
    fluke = half + [(u, -v) for u, v in half[-2:0:-1]]
    orca.add(build_fin('fluke', fin_points(fluke, origin=(-0.98 * k, 0, 0), plane='XY'), dark, 0.05))
    paddle = [(0.0, 0.03), (0.12, 0.0), (0.1, -0.26), (0.0, -0.42), (-0.14, -0.4), (-0.15, -0.18), (-0.11, 0.03)]
    for side in (1, -1):
        origin = (0.42 * k, 0.24, -0.2)
        pts = fin_points(paddle, origin=origin, tilt=math.radians(58), mirror_y=side < 0)
        hinge = ((origin[0], origin[1] * side, origin[2]), (1, 0, 0), math.radians(12) * side, 1, 0.6)
        orca.add(build_fin(f'flipper_{side}', pts, dark, 0.05), hinge=hinge)
    orca.eye_natural(s=0.15, theta=math.radians(177), radius=0.03, iris=(0.2, 0.13, 0.07))
    render_frames(orca, os.path.join(SEA_DIR, 'orca', 'swim-natural.png'), 12, 'orca-natural')


def make_puffer_natural(puffed=False):
    new_scene(460, 460, 3.0, target=(-0.05, 0, 0), studio=True)
    k = 1.75 if puffed else 1.0
    prof = Profile(
        length=1.5 * (1.08 if puffed else 1), width=0.33 * k, top=0.35 * k, bottom=0.36 * k,
        peak=0.4, front=0.55, back=0.85 if not puffed else 0.6, peduncle=0.2 / k, boxy=2.1,
    )
    olive, cream, dark = rgb(0.56, 0.47, 0.22), rgb(0.96, 0.94, 0.86), rgb(0.2, 0.15, 0.07)
    rng = np.random.default_rng(11)
    spots = [(rng.uniform(0.22, 0.9), rng.uniform(0.12, 0.88) * math.pi, rng.uniform(0.022, 0.045)) for _ in range(46)]

    def paint(X, Y, Z, S, TH):
        colour = np.broadcast_to(olive, X.shape + (3,)).copy()
        colour = mix(colour, rgb(0.4, 0.33, 0.14), sstep(0.1, 0.34 * k, Z) * 0.6)
        mask = np.zeros(X.shape)
        for s, th, r in spots:
            for side in (1, -1):
                px, py, pz = (float(v) for v in prof.point(s, th))
                d = np.sqrt((X - px) ** 2 + (Y - py * side) ** 2 + (Z - pz) ** 2)
                mask = np.maximum(mask, 1 - sstep(r * k * 0.8, r * k * 1.2, d))
        colour = mix(colour, dark, mask * 0.8)
        belly = -0.07 * k + 0.02 * k * np.sin(X * 11)
        return mix(colour, cream, 1 - sstep(-0.04, 0.04, Z - belly))

    skin = natural_skin('puffer_n', prof, paint, coat=0.2)
    fin_mat = fin_material('puffer_n_fin', (0.78, 0.7, 0.45), (0.5, 0.42, 0.2), (0.86, 0.8, 0.6), rays=9, tip_alpha=0.5)
    puffer = Creature(prof, axis='y', amplitude=0.05 if puffed else 0.14, wave=0.9, power=2.2)
    puffer.add(build_body('body', prof, skin, rings=96, around=64))
    tail = [(0.08, 0), (0.0, 0.08), (-0.2, 0.19), (-0.32, 0.17), (-0.3, 0), (-0.32, -0.17), (-0.2, -0.19), (0.0, -0.08)]
    add_fins(puffer, prof, fin_mat, tail, dorsal=(0.72, 0.9, 0.12, 0.5), anal=(0.74, 0.9, 0.1, 0.5), pectoral=(0.34, -8, 0.9, 24))
    nose = float(prof.x_of(0))
    verts, faces = uv_sphere((nose - 0.035, 0, -0.03 * k), 0.05, scale=(0.8, 1.0, 0.75))  # 喙状的小嘴
    puffer.add(add_mesh('beak', verts, faces, principled('beak_n', (0.9, 0.86, 0.74), roughness=0.4, coat=0.3)), rigid=True)
    if puffed:
        spikes_v, spikes_f = [], []
        golden = math.pi * (3 - math.sqrt(5))
        total = 170
        for i in range(total):
            zz = 1 - 2 * (i + 0.5) / total
            th = math.atan2(zz, math.cos(golden * i) * math.sqrt(1 - zz * zz))
            s = 0.5 - 0.5 * math.sin(golden * i) * math.sqrt(1 - zz * zz)
            if s < 0.3 or s > 0.9:
                continue
            base = Vector([float(v) for v in prof.point(s, th)])
            p1 = Vector([float(v) for v in prof.point(s + 0.01, th)])
            p2 = Vector([float(v) for v in prof.point(s, th + 0.02)])
            normal = (p2 - base).cross(p1 - base).normalized()
            if normal.dot(Vector((0, base.y, base.z))) < 0:
                normal = -normal
            t1 = (p1 - base).normalized()
            t2 = normal.cross(t1)
            start = len(spikes_v)
            for q in range(6):
                ang = 2 * math.pi * q / 6
                spikes_v.append(base - normal * 0.01 + (t1 * math.cos(ang) + t2 * math.sin(ang)) * 0.022)
            spikes_v.append(base + normal * 0.11)
            spikes_f += [(start + q, start + (q + 1) % 6, start + 6) for q in range(6)]
        puffer.add(add_mesh('spikes', spikes_v, spikes_f, principled('spike_n', (0.93, 0.9, 0.78), roughness=0.4), smooth=False))
    puffer.eye_natural(s=0.2 if not puffed else 0.17, theta=math.radians(150), radius=0.07, iris=(0.85, 0.62, 0.15), sink=0.5)
    render_frames(puffer, os.path.join(SEA_DIR, 'puffer', 'puffed-natural.png' if puffed else 'swim-natural.png'), 12, 'puffed-natural' if puffed else 'puffer-natural')


def make_butterfly_natural():
    new_scene(320, 320, 2.08, target=(-0.11, 0, 0), studio=True)
    prof = Profile(length=1.3, width=0.13, top=0.45, bottom=0.43, peak=0.46, front=0.92, back=0.85, peduncle=0.2, boxy=2.0)
    yellow, white, black = rgb(0.98, 0.8, 0.08), rgb(0.97, 0.96, 0.9), rgb(0.05, 0.05, 0.07)

    def paint(X, Y, Z, S, TH):
        colour = np.broadcast_to(yellow, X.shape + (3,)).copy()
        colour = mix(colour, rgb(0.86, 0.62, 0.03), sstep(0.12, 0.44, Z) * 0.55)
        colour = mix(colour, rgb(1.0, 0.9, 0.42), sstep(-0.08, -0.42, Z) * 0.6)
        colour = colour * (1 - 0.11 * scales(S, TH, along=30, around=26))[..., None]
        colour = colour * (1 - 0.2 * gill(S, Z))[..., None]
        colour = mix(colour, white, (1 - sstep(0.0, 0.015, np.abs(S - 0.845) - 0.016)))  # 尾柄上的白环
        return mix(colour, black, (1 - sstep(0.0, 0.015, np.abs(S - 0.89) - 0.018)))

    fish = Creature(prof, axis='y', amplitude=0.19, wave=1.1, power=1.8)
    fish.add(build_body('body', prof, natural_skin('butterfly_n', prof, paint), rings=96, around=64))
    fin_mat = fin_material('butterfly_n_fin', (0.98, 0.82, 0.15), (0.82, 0.6, 0.04), (1.0, 0.9, 0.45), rays=13, tip_alpha=0.5)
    tail = [(0.08, 0), (0.0, 0.1), (-0.2, 0.25), (-0.32, 0.24), (-0.25, 0), (-0.32, -0.24), (-0.2, -0.25), (0.0, -0.1)]
    add_fins(fish, prof, fin_mat, tail, dorsal=(0.28, 0.85, 0.15, 0.3), anal=(0.52, 0.85, 0.14, 0.3), pectoral=(0.33, -18, 0.9, 20))
    fish.eye_natural(s=0.18, theta=math.radians(158), radius=0.05, iris=(0.92, 0.76, 0.2))
    render_frames(fish, os.path.join(SEA_DIR, 'butterfly', 'swim-natural.png'), 12, 'butterfly-natural')


def make_chromis_natural():
    new_scene(320, 320, 2.25, target=(-0.14, 0, 0), studio=True)
    prof = Profile(length=1.42, width=0.14, top=0.29, bottom=0.27, peak=0.36, front=0.64, back=1.0, peduncle=0.18, boxy=2.0)
    back, flank, belly = rgb(0.07, 0.36, 0.66), rgb(0.26, 0.7, 0.78), rgb(0.9, 0.96, 0.95)

    def paint(X, Y, Z, S, TH):
        colour = np.broadcast_to(flank, X.shape + (3,)).copy()
        colour = mix(colour, back, sstep(0.02, 0.24, Z))
        colour = mix(colour, belly, sstep(-0.06, -0.22, Z))
        colour = colour * (1 - 0.13 * scales(S, TH, along=32, around=22))[..., None]
        colour = colour * (1 - 0.3 * gill(S, Z, at=0.25))[..., None]
        return mix(colour, rgb(0.03, 0.12, 0.3), (1 - sstep(0.0, 0.02, np.abs(S - 0.92) - 0.03)) * 0.6)

    fish = Creature(prof, axis='y', amplitude=0.2, wave=1.15, power=1.8)
    fish.add(build_body('body', prof, natural_skin('chromis_n', prof, paint, coat=0.35), rings=96, around=64))
    fin_mat = fin_material('chromis_n_fin', (0.3, 0.62, 0.78), (0.08, 0.3, 0.55), (0.7, 0.9, 0.95), rays=12, tip_alpha=0.45)
    fork = [(0.08, 0), (0.0, 0.07), (-0.2, 0.22), (-0.4, 0.3), (-0.3, 0.13), (-0.16, 0), (-0.3, -0.13), (-0.4, -0.3), (-0.2, -0.22), (0.0, -0.07)]
    add_fins(fish, prof, fin_mat, fork, dorsal=(0.3, 0.8, 0.11, 0.5), anal=(0.58, 0.8, 0.09, 0.5), pectoral=(0.33, -16, 0.85, 22))
    fish.eye_natural(s=0.14, theta=math.radians(160), radius=0.045, iris=(0.7, 0.82, 0.86))
    render_frames(fish, os.path.join(SEA_DIR, 'chromis', 'swim-natural.png'), 12, 'chromis-natural')


def make_clown_natural():
    new_scene(320, 320, 2.18, target=(-0.13, 0, 0), studio=True)
    prof = Profile(length=1.42, width=0.17, top=0.32, bottom=0.32, peak=0.4, front=0.62, back=0.88, peduncle=0.25, boxy=2.0)
    orange, white, black = rgb(0.95, 0.4, 0.04), rgb(0.97, 0.97, 0.94), rgb(0.04, 0.04, 0.06)

    def paint(X, Y, Z, S, TH):
        colour = np.broadcast_to(orange, X.shape + (3,)).copy()
        colour = mix(colour, rgb(0.82, 0.27, 0.02), sstep(0.08, 0.32, Z) * 0.6)
        colour = mix(colour, rgb(1.0, 0.58, 0.16), sstep(-0.05, -0.3, Z) * 0.6)
        colour = colour * (1 - 0.1 * scales(S, TH, along=30, around=22))[..., None]
        bands = (
            (S - (0.25 + 0.04 * np.cos(Z * 7)), 0.03),
            (S - (0.56 - 0.055 * np.exp(-((Z / 0.15) ** 2))), 0.042),
            (S - 0.87, 0.024),
        )
        for offset, half in bands:
            d = np.abs(offset)
            colour = mix(colour, black, 1 - sstep(half + 0.005, half + 0.018, d))
            colour = mix(colour, white, 1 - sstep(half - 0.006, half + 0.003, d))
        return colour

    fish = Creature(prof, axis='y', amplitude=0.19, wave=1.1, power=1.8)
    fish.add(build_body('body', prof, natural_skin('clown_n', prof, paint), rings=96, around=64))
    fin_mat = fin_material('clown_n_fin', (0.95, 0.46, 0.06), (0.78, 0.26, 0.02), (0.04, 0.04, 0.06), rays=11, tip_alpha=0.78)
    tail = [(0.08, 0), (0.0, 0.09), (-0.18, 0.21), (-0.3, 0.19), (-0.34, 0), (-0.3, -0.19), (-0.18, -0.21), (0.0, -0.09)]
    add_fins(fish, prof, fin_mat, tail, dorsal=(0.26, 0.84, 0.12, 0.3), anal=(0.58, 0.84, 0.1, 0.3), pectoral=(0.34, -20, 0.95, 22))
    fish.eye_natural(s=0.13, theta=math.radians(160), radius=0.05, iris=(0.8, 0.4, 0.08))
    render_frames(fish, os.path.join(SEA_DIR, 'clownfish', 'swim-natural.png'), 12, 'clownfish-natural')


def make_manta_natural():
    new_scene(520, 520, 2.55, yaw=math.radians(32), pitch=math.radians(34), target=(-0.26, 0, 0.02), studio=True)
    prof = WingProfile(length=1.5, span=1.0, head=0.3, thick=0.1, ridge=0.12)
    ink, deep, white = rgb(0.06, 0.08, 0.14), rgb(0.02, 0.03, 0.06), rgb(0.95, 0.96, 0.96)

    def paint(X, Y, Z, S, TH):
        top = sstep(-0.3, 0.3, np.sin(WingProfile.spread(TH)))
        reach = np.abs(Y) / prof.span
        back = mix(np.broadcast_to(ink, X.shape + (3,)).copy(), deep, sstep(0.3, 1.0, reach) * 0.8)
        for side in (1, -1):
            back = mix(back, rgb(0.72, 0.76, 0.8), blob(X, Y * side, 0.22, 0.32, 0.2, 0.07, rot=0.75, feather=0.25) * 0.8)  # 肩斑
        belly = mix(np.broadcast_to(white, X.shape + (3,)).copy(), rgb(0.6, 0.63, 0.68), sstep(0.6, 1.0, reach) * 0.6)
        return mix(belly, back, top)

    skin = natural_skin('manta_n', prof, paint, coat=0.35)
    dark = principled('manta_n_fin', (0.04, 0.055, 0.1), roughness=0.36, coat=0.35)

    def flap(rest, phase):
        reach = np.abs(rest[:, 1]) / prof.span
        lift = 0.3 * reach ** 1.5 * np.sin(phase - 1.3 * reach) - 0.045 * (1 - reach) * np.sin(phase)
        behind = np.clip(-0.74 - rest[:, 0], 0, None)
        return lift + 0.07 * behind * np.sin(phase - 3.0 * behind)

    manta = Creature(prof, axis='z', amplitude=0, flap=flap)
    manta.add(build_body('body', prof, skin, rings=96, around=96))
    tail_pts = [Vector((-0.72 - 0.95 * t, 0, -0.03 * t)) for t in np.linspace(0, 1, 14)]
    verts, faces = tube(tail_pts, 0.018)
    manta.add(add_mesh('tail', verts, faces, dark))
    horn = [(-0.04, 0.05), (0.12, 0.05), (0.24, 0.0), (0.26, -0.07), (0.16, -0.12), (0.02, -0.08), (-0.05, -0.02)]
    front = float(prof.x_of(0.03))
    for side in (1, -1):
        pts = fin_points(horn, origin=(front, 0.2, -0.02), yaw=math.radians(14), mirror_y=side < 0)
        manta.add(build_fin(f'horn_{side}', pts, dark, 0.045))
    manta.eye_natural(s=0.085, theta=math.radians(172), radius=0.04, iris=(0.25, 0.2, 0.15), sink=0.45)
    render_frames(manta, os.path.join(SEA_DIR, 'manta', 'swim-natural.png'), 12, 'manta-natural')


# ----------------------------------------------------------------------------
# 布景：沙地、礁石、珊瑚；海星单独一张
# ----------------------------------------------------------------------------
def fbm(p, octaves=4):
    total, amp, freq = 0.0, 0.5, 1.0
    for _ in range(octaves):
        total += amp * noise.noise(p * freq)
        amp *= 0.5
        freq *= 2.0
    return total


def rock(name, centre, radius, squash, mat, seed):
    bm = bmesh.new()
    bmesh.ops.create_icosphere(bm, subdivisions=4, radius=1.0)
    verts = []
    for v in bm.verts:
        d = 1 + 0.42 * fbm(v.co * 1.3 + Vector((seed, seed * 2, 0))) + 0.08 * fbm(v.co * 5 + Vector((0, 0, seed)), 2)
        verts.append(Vector((v.co.x * radius * d, v.co.y * radius * d * 0.8, max(v.co.z * radius * d * squash, -0.15))) + Vector(centre))
    faces = [tuple(v.index for v in f.verts) for f in bm.faces]
    bm.free()
    return add_mesh(name, verts, faces, mat, subsurf=1)


def make_decor():
    new_scene(1120, 720, 11.2, yaw=0.0, pitch=math.radians(17), target=(0, 0, 3.05), gain=0.62)
    sand_mat = principled('sand', (0.97, 0.85, 0.6), roughness=0.9, coat=0)
    nx, ny = 150, 90
    verts, faces = [], []
    for j in range(ny + 1):
        for i in range(nx + 1):
            x = -7 + 14 * i / nx
            y = -9.0 + 11.6 * j / ny
            mound = 1.15 * math.exp(-((x - 3.8) / 2.5) ** 2) + 0.3 * math.exp(-((x + 3.2) / 2.2) ** 2)
            z = mound + 0.3 * fbm(Vector((x * 0.35, y * 0.35, 1.7)), 3) + 0.035 * math.sin(x * 4.2 + 1.5 * math.sin(y * 1.3))  # 沙纹
            verts.append((x, y, z))
    for j in range(ny):
        for i in range(nx):
            a = j * (nx + 1) + i
            faces.append((a, a + 1, a + nx + 2, a + nx + 1))
    add_mesh('sand', verts, faces, sand_mat)

    stone = principled('stone', (0.5, 0.57, 0.74), roughness=0.8, coat=0)
    stone_dark = principled('stone_dark', (0.4, 0.48, 0.66), roughness=0.8, coat=0)
    rock('rock_big', (4.3, 1.3, 1.55), 1.6, 0.9, stone, 3.1)
    rock('rock_mid', (2.5, 0.4, 1.0), 0.9, 0.75, stone_dark, 8.4)
    rock('rock_small', (5.4, -0.8, 0.95), 0.6, 0.7, stone_dark, 5.5)
    rock('pebble_a', (-1.6, 0.2, 0.3), 0.34, 0.6, stone_dark, 1.2)
    rock('pebble_b', (-4.4, 0.9, 0.45), 0.5, 0.6, stone, 6.6)
    rock('pebble_c', (-0.1, -2.6, 0.12), 0.2, 0.6, stone, 2.9)
    rock('pebble_d', (1.6, -2.2, 0.35), 0.16, 0.6, stone_dark, 4.4)

    def fingers(centre, colour, count, height, seed):
        mat = principled(f'coral_{seed}', colour, roughness=0.55, coat=0.15)
        rng = np.random.default_rng(seed)
        for i in range(count):
            lean = Vector((rng.uniform(-0.45, 0.45), rng.uniform(-0.3, 0.3), 1)).normalized()
            h = height * rng.uniform(0.55, 1.0)
            r = rng.uniform(0.13, 0.19)
            base = Vector(centre) + Vector((rng.uniform(-0.4, 0.4), rng.uniform(-0.25, 0.25), 0))
            verts, faces = uv_sphere((0, 0, 0), 1.0, segments=16, rings=10)
            up = lean
            side = up.cross(Vector((0, 1, 0))).normalized()
            fwd = side.cross(up)
            placed = [base + up * (h * 0.5) + side * v.x * r + fwd * v.y * r + up * v.z * h * 0.55 for v in verts]
            add_mesh(f'coral_{seed}_{i}', placed, faces, mat)

    fingers((3.3, -0.9, 1.0), (1.0, 0.42, 0.56), 8, 1.2, 11)  # 粉色指状珊瑚
    fingers((-3.4, 0.4, 0.4), (1.0, 0.6, 0.22), 6, 0.8, 23)  # 橙色
    fingers((5.0, -1.9, 0.95), (0.68, 0.52, 0.97), 6, 0.95, 37)  # 淡紫
    fingers((-5.0, -1.2, 0.3), (0.42, 0.86, 0.72), 5, 0.7, 51)  # 薄荷绿

    def lathe(name, profile, centre, mat, segments=22, wobble=0.0, seed=0.0):
        """把一条 (半径, 高度) 轮廓绕竖轴转一圈；wobble 让边缘有点起伏，不那么像车出来的。"""
        verts, faces = [], []
        for i, (r, z) in enumerate(profile):
            for j in range(segments):
                ang = 2 * math.pi * j / segments
                rr = r * (1 + wobble * math.sin(ang * 5 + seed + i * 0.7))
                verts.append(Vector((math.cos(ang) * rr, math.sin(ang) * rr * 0.9, z)) + Vector(centre))
        for i in range(len(profile) - 1):
            for j in range(segments):
                p0 = i * segments + j
                p1 = i * segments + (j + 1) % segments
                faces.append((p0, p1, p1 + segments, p0 + segments))
        faces.append(tuple(range(segments - 1, -1, -1)))
        faces.append(tuple((len(profile) - 1) * segments + j for j in range(segments)))
        return add_mesh(name, verts, faces, mat, subsurf=1)

    # 管状海绵：三根高矮不一的筒，筒口往里收
    sponge = principled('sponge', (1.0, 0.72, 0.22), roughness=0.6, coat=0.1)
    for i, (dx, dy, h, r) in enumerate(((0, 0, 1.0, 0.24), (0.42, -0.2, 0.7, 0.2), (-0.36, 0.15, 0.55, 0.18))):
        lathe(f'sponge_{i}', [(r * 0.8, -0.1), (r, 0.1), (r * 1.05, h * 0.7), (r * 1.12, h), (r * 0.8, h + 0.03), (r * 0.62, h - 0.12), (r * 0.5, h - 0.4)], (-2.2 + dx, 1.3 + dy, 0.25), sponge, wobble=0.04, seed=i)

    # 桌面珊瑚：一根短柄托着一片宽而薄的盘
    table = principled('table_coral', (0.82, 0.62, 0.98), roughness=0.55, coat=0.15)
    lathe('table', [(0.16, -0.1), (0.14, 0.35), (0.3, 0.5), (0.95, 0.62), (1.02, 0.7), (0.9, 0.76), (0.3, 0.72), (0.05, 0.7)], (-0.6, 1.5, 0.02), table, wobble=0.07, seed=2.0)

    # 海葵：鼓鼓的底座上一圈由小球串成的触手，尖端发白
    anemone = principled('anemone', (1.0, 0.56, 0.5), roughness=0.5, coat=0.2)
    anemone_tip = principled('anemone_tip', (1.0, 0.9, 0.82), roughness=0.5, coat=0.2)
    heart = Vector((-0.7, -1.0, 0.18))
    verts, faces = uv_sphere(heart, 0.4, scale=(1, 0.9, 0.6))
    add_mesh('anemone_base', verts, faces, anemone)
    rng = np.random.default_rng(5)
    for i in range(11):
        ang = 2 * math.pi * i / 11 + rng.uniform(-0.15, 0.15)
        out = Vector((math.cos(ang), math.sin(ang) * 0.8, 0))
        curl = rng.uniform(0.15, 0.4)
        for j in range(6):
            t = j / 5
            pos = heart + out * (0.14 + 0.36 * t + curl * t * t) + Vector((0, 0, 0.16 + 0.62 * t - 0.2 * t * t))
            verts, faces = uv_sphere(pos, 0.085 * (1 - 0.45 * t), segments=12, rings=8)
            add_mesh(f'anemone_{i}_{j}', verts, faces, anemone_tip if j >= 4 else anemone)

    dome_mat = principled('brain', (0.98, 0.66, 0.3), roughness=0.6, coat=0.1)
    bm = bmesh.new()
    bmesh.ops.create_icosphere(bm, subdivisions=4, radius=1.0)
    dome = []
    for v in bm.verts:
        d = 1 + 0.06 * math.sin(v.co.x * 14 + 3 * math.sin(v.co.y * 6)) * math.cos(v.co.z * 5)  # 脑珊瑚的沟回
        dome.append(Vector((v.co.x * 0.7 * d, v.co.y * 0.6 * d, max(v.co.z * 0.5 * d, -0.1))) + Vector((1.0, 0.3, 0.72)))
    dome_faces = [tuple(v.index for v in f.verts) for f in bm.faces]
    bm.free()
    add_mesh('brain', dome, dome_faces, dome_mat, subsurf=1)

    scene = bpy.context.scene
    os.makedirs(ASSET_DIR, exist_ok=True)
    out = '/tmp/sea_draft/decor.png' if DRAFT else os.path.join(ASSET_DIR, 'reef.png')
    scene.render.filepath = out
    bpy.ops.render.render(write_still=True)
    print(f'[sea-assets] {out}')


def make_starfish():
    new_scene(192, 192, 2.5, yaw=0.0, pitch=math.radians(48), target=(0, 0, 0.05), gain=0.55)
    mat = principled('star', (1.0, 0.42, 0.22), roughness=0.5, coat=0.3)
    dot = principled('star_dot', (1.0, 0.8, 0.55), roughness=0.5, coat=0.3)
    arms, rings, around = 5, 14, 10
    verts, faces = [], []
    # 每条腕是一根逐渐变细的圆角柱，沿地面向外伸；中心鼓起
    for a in range(arms):
        ang = 2 * math.pi * a / arms + math.radians(90 - 14)
        direction = Vector((math.cos(ang), math.sin(ang), 0))
        side = Vector((-direction.y, direction.x, 0))
        start = len(verts)
        for i in range(rings + 1):
            t = i / rings
            r = 0.36 * (1 - t) ** 0.75 + 0.05
            bend = 0.12 * math.sin(t * 2.2 + a)
            centre = direction * (t * 1.02) + side * bend * t
            for j in range(around):
                th = 2 * math.pi * j / around
                verts.append(centre + side * math.cos(th) * r + Vector((0, 0, max(math.sin(th), -0.25) * r * 0.62 + 0.12)))
        for i in range(rings):
            for j in range(around):
                p = start + i * around + j
                q = start + i * around + (j + 1) % around
                faces.append((p, q, q + around, p + around))
        faces.append(tuple(start + rings * around + j for j in range(around)))
    add_mesh('star', verts, faces, mat, subsurf=1)
    hub, hub_faces = uv_sphere((0, 0, 0.14), 0.44, scale=(1, 1, 0.5))
    add_mesh('hub', hub, hub_faces, mat)
    rng = np.random.default_rng(3)
    for a in range(arms):
        ang = 2 * math.pi * a / arms + math.radians(90 - 14)
        for t in (0.22, 0.45, 0.66):
            r = 0.36 * (1 - t) ** 0.75 + 0.05
            bend = 0.12 * math.sin(t * 2.2 + a)
            p = Vector((math.cos(ang), math.sin(ang), 0)) * t * 1.02 + Vector((-math.sin(ang), math.cos(ang), 0)) * bend * t
            dv, df = uv_sphere((p.x + rng.uniform(-0.02, 0.02), p.y, 0.12 + r * 0.6), 0.05 * (1.2 - t), segments=10, rings=6)
            add_mesh('dot', dv, df, dot)
    scene = bpy.context.scene
    out = '/tmp/sea_draft/starfish.png' if DRAFT else os.path.join(ASSET_DIR, 'starfish.png')
    os.makedirs(os.path.dirname(out), exist_ok=True)
    scene.render.filepath = out
    bpy.ops.render.render(write_still=True)
    print(f'[sea-assets] {out}')


JOBS = {
    'orca': [make_orca],
    'puffer': [lambda: make_puffer(False), lambda: make_puffer(True)],
    'butterfly': [make_butterfly],
    'chromis': [make_chromis],
    'clownfish': [make_clown],
    'manta': [make_manta],
    'decor': [make_decor],
    'starfish': [make_starfish],
}

NATURAL_JOBS = {
    'orca': [make_orca_natural],
    'puffer': [lambda: make_puffer_natural(False), lambda: make_puffer_natural(True)],
    'butterfly': [make_butterfly_natural],
    'chromis': [make_chromis_natural],
    'clownfish': [make_clown_natural],
    'manta': [make_manta_natural],
}

if __name__ == '__main__':
    jobs = NATURAL_JOBS if '--natural' in sys.argv else JOBS
    wanted = [arg for arg in sys.argv[1:] if not arg.startswith('--')] or list(jobs)
    for key in wanted:
        if key not in jobs:
            sys.exit(f'未知的项目：{key}（可选：{", ".join(jobs)}）')
        for job in jobs[key]:
            job()
