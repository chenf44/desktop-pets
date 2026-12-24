"""生成占位宠物「团子」的全部动画（透明 WebM），输出到 pets/tuanzi/。

团子是程序画出来的原创角色，只用来在猫狗素材做好之前验证程序。
每段动画的首尾帧都是同一个标准站姿（睡觉的入睡/循环段除外），这样段与段之间能无缝衔接。

用法：python3 tools/make_placeholder.py
依赖：Pillow、ffmpeg（带 libvpx-vp9）。
"""
from __future__ import annotations

import math
import subprocess
import sys
from pathlib import Path

from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "pets" / "tuanzi"
W, H, FPS, SS = 640, 360, 24, 2  # SS = 超采样倍数，画大再缩小来抗锯齿
CX, FEET = W / 2, H * 0.88
BODY_W, BODY_H = 170, 150
OUTLINE, FILL, CHEEK, EAR = (96, 70, 52, 255), (255, 246, 228, 255), (255, 170, 170, 255), (255, 214, 190, 255)


def ease(t: float) -> float:
    """缓入缓出，t 取 0~1。"""
    return 0.5 - 0.5 * math.cos(math.pi * min(max(t, 0.0), 1.0))


def bump(t: float, start: float, end: float) -> float:
    """在 [start, end] 内从 0 升到 1 再回到 0，区间外为 0。"""
    if t <= start or t >= end:
        return 0.0
    return math.sin(math.pi * (t - start) / (end - start))


def draw(pose: dict) -> Image.Image:
    """按姿态参数画一帧。"""
    img = Image.new("RGBA", (W * SS, H * SS), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    sx, sy = pose.get("sx", 1.0), pose.get("sy", 1.0)
    lift, lean = pose.get("lift", 0.0), pose.get("lean", 0.0)
    w, h = BODY_W * sx, BODY_H * sy
    bottom = FEET - lift
    cx = CX + lean * 0.5
    top_cx = CX + lean  # 上半身随 lean 偏移，形成摇摆
    line = 5 * SS

    def P(x: float, y: float) -> tuple[float, float]:
        return (x * SS, y * SS)

    def ellipse(x0, y0, x1, y1, fill, outline=None, width=0):
        d.ellipse([P(x0, y0), P(x1, y1)], fill=fill, outline=outline, width=width)

    # 脚：悬空时垂下来并晃动
    dangle, swing = pose.get("dangle", 0.0), pose.get("swing", 0.0)
    for side in (-1, 1):
        fx = cx + side * w * 0.22 + swing * 6
        fy = bottom + dangle * 14
        ellipse(fx - 17, fy - 12, fx + 17, fy + 8, EAR, OUTLINE, line)
    # 耳朵
    for side in (-1, 1):
        ex = top_cx + side * w * 0.30
        ey = bottom - h + 12
        ellipse(ex - 20, ey - 24, ex + 20, ey + 22, EAR, OUTLINE, line)
    # 身体
    ellipse(cx - w / 2 + (top_cx - cx) * 0.5, bottom - h, cx + w / 2 + (top_cx - cx) * 0.5, bottom, FILL, OUTLINE, line)
    face_x = (cx + top_cx) / 2 + pose.get("look", 0.0) * 8
    face_y = bottom - h * 0.56
    # 腮红
    blush = pose.get("blush", 0.6)
    k = min(blush, 1.0)  # 直接按浓度混进身体底色：ImageDraw 不做透明混合，半透明色会在身体上开洞
    cheek = tuple(round(FILL[i] + (CHEEK[i] - FILL[i]) * k) for i in range(3)) + (255,)
    for side in (-1, 1):
        ellipse(face_x + side * 44 - 15, face_y + 8, face_x + side * 44 + 15, face_y + 24, cheek)
    # 眼睛
    eyes = pose.get("eyes", "open")
    for side in (-1, 1):
        ex, ey = face_x + side * 27, face_y - 4
        if eyes == "open":
            ellipse(ex - 8, ey - 10, ex + 8, ey + 10, OUTLINE)
            ellipse(ex - 4, ey - 7, ex + 1, ey - 2, (255, 255, 255, 255))
        elif eyes == "wide":
            ellipse(ex - 11, ey - 13, ex + 11, ey + 13, (255, 255, 255, 255), OUTLINE, 4 * SS)
            ellipse(ex - 4, ey - 4, ex + 4, ey + 4, OUTLINE)
        elif eyes == "closed":
            d.line([P(ex - 10, ey), P(ex + 10, ey)], fill=OUTLINE, width=line)
        elif eyes == "happy":
            d.arc([P(ex - 10, ey - 6), P(ex + 10, ey + 12)], 180, 360, fill=OUTLINE, width=line)
        elif eyes == "squeeze":
            d.line([P(ex - side * 9, ey - 8), P(ex + side * 7, ey), P(ex - side * 9, ey + 8)], fill=OUTLINE, width=line, joint="curve")
        elif eyes == "dizzy":
            d.line([P(ex - 9, ey - 9), P(ex + 9, ey + 9)], fill=OUTLINE, width=line)
            d.line([P(ex - 9, ey + 9), P(ex + 9, ey - 9)], fill=OUTLINE, width=line)
    # 嘴
    mouth = pose.get("mouth", "smile")
    mx, my = face_x, face_y + 16
    if mouth == "smile":
        d.arc([P(mx - 9, my - 8), P(mx + 9, my + 8)], 20, 160, fill=OUTLINE, width=4 * SS)
    elif mouth == "open":
        ellipse(mx - 8, my - 4, mx + 8, my + 12, (214, 96, 96, 255), OUTLINE, 3 * SS)
    elif mouth == "flat":
        d.line([P(mx - 7, my + 3), P(mx + 7, my + 3)], fill=OUTLINE, width=4 * SS)
    # 特效：爱心
    heart = pose.get("heart", 0.0)
    if heart > 0:
        hx, hy, r = top_cx, bottom - h - 26 - heart * 16, 11 * (0.6 + 0.4 * heart)
        color = (255, 96, 120, int(255 * min(heart * 1.5, 1.0)))
        ellipse(hx - 2 * r, hy - r, hx, hy + r, color)
        ellipse(hx, hy - r, hx + 2 * r, hy + r, color)
        d.polygon([P(hx - 1.9 * r, hy + 0.35 * r), P(hx + 1.9 * r, hy + 0.35 * r), P(hx, hy + 2.3 * r)], fill=color)
    # 特效：绕头转的星星
    stars = pose.get("stars")
    if stars is not None:
        for k in range(3):
            ang = stars + k * 2 * math.pi / 3
            sxp, syp = top_cx + math.cos(ang) * 62, bottom - h - 8 + math.sin(ang) * 12
            pts = []
            for i in range(10):
                rr = 11 if i % 2 == 0 else 4.5
                a = -math.pi / 2 + i * math.pi / 5
                pts.append(P(sxp + math.cos(a) * rr, syp + math.sin(a) * rr))
            d.polygon(pts, fill=(255, 206, 84, 255), outline=OUTLINE)
    # 特效：睡觉的小气泡（由小变大、上升、淡出）
    for phase in pose.get("bubbles", []):
        if 0 < phase < 1:
            bx, by, br = top_cx + 58 + phase * 22, bottom - h - 6 - phase * 46, 5 + phase * 9
            alpha = int(230 * math.sin(math.pi * phase))
            ellipse(bx - br, by - br, bx + br, by + br, (190, 225, 255, alpha // 2), (120, 170, 220, alpha), 2 * SS)
    return img.resize((W, H), Image.LANCZOS)


STAND = {}
SLEEP = {"sy": 0.74, "sx": 1.14, "eyes": "closed", "mouth": "flat", "blush": 0.4}


def mix(a: dict, b: dict, k: float) -> dict:
    """两个姿态之间按 k 插值数值参数；非数值参数过半后取 b。"""
    out = dict(b if k >= 0.5 else a)
    for key in ("sx", "sy", "lift", "lean", "blush"):
        default = 0.6 if key == "blush" else (1.0 if key in ("sx", "sy") else 0.0)
        out[key] = a.get(key, default) + (b.get(key, default) - a.get(key, default)) * k
    return out


def idle(t, dur):
    breath = math.sin(2 * math.pi * t / 2.0)
    blink = any(abs(t - at) < 0.07 for at in (1.4, 3.1))
    return {"sy": 1 + 0.025 * breath, "sx": 1 - 0.015 * breath, "eyes": "closed" if blink else "open"}


def click_happy(t, dur):
    crouch = bump(t, 0.0, 0.35)
    jump = bump(t, 0.3, 1.1)
    land = bump(t, 1.1, 1.45)
    return {
        "sy": 1 - 0.16 * crouch + 0.10 * jump - 0.14 * land,
        "sx": 1 + 0.10 * crouch - 0.06 * jump + 0.10 * land,
        "lift": 62 * jump,
        "eyes": "happy" if 0.25 < t < 1.6 else "open",
        "mouth": "open" if 0.3 < t < 1.3 else "smile",
        "heart": bump(t, 0.45, 1.7),
    }


def click_shy(t, dur):
    k = bump(t, 0.0, dur)
    return {
        "lean": 9 * math.sin(2 * math.pi * t * 2) * k,
        "sy": 1 - 0.05 * k,
        "blush": 0.6 + 0.4 * min(k * 2, 1),
        "eyes": "squeeze" if 0.2 < t < dur - 0.3 else "open",
        "mouth": "flat" if 0.2 < t < dur - 0.3 else "smile",
    }


def drag(t, dur):
    swing = math.sin(2 * math.pi * t / dur)
    return {"sy": 1.12, "sx": 0.92, "dangle": 1.0, "swing": swing, "lean": 5 * swing, "eyes": "wide", "mouth": "open"}


def impact(t, dur):
    k = bump(t, 0.0, dur)
    on = 0.15 < t < dur - 0.3
    return {
        "lean": 12 * math.sin(2 * math.pi * t * 1.5) * k,
        "sy": 1 - 0.06 * k,
        "eyes": "dizzy" if on else "open",
        "mouth": "open" if on else "smile",
        "stars": 2 * math.pi * t * 1.2 if on else None,
    }


def sway(t, dur):
    k = bump(t, 0.0, dur)
    return {"lean": 16 * math.sin(2 * math.pi * t * 1.0) * min(k * 3, 1), "eyes": "happy" if k > 0.2 else "open", "sy": 1 + 0.02 * math.sin(4 * math.pi * t)}


def stretch(t, dur):
    k = bump(t, 0.2, dur - 0.2)
    return {"sy": 1 + 0.20 * k, "sx": 1 - 0.10 * k, "eyes": "closed" if k > 0.3 else "open", "mouth": "open" if k > 0.5 else "smile"}


def sleep_start(t, dur):
    return mix(STAND, SLEEP, ease(t / (dur - 0.2)))


def sleep_loop(t, dur):
    breath = math.sin(2 * math.pi * t / dur)
    pose = dict(SLEEP)
    pose["sy"] = SLEEP["sy"] + 0.02 * breath
    pose["sx"] = SLEEP["sx"] - 0.012 * breath
    pose["bubbles"] = [t / dur, (t / dur + 0.5) % 1.0]
    return pose


def sleep_end(t, dur):
    pose = mix(SLEEP, STAND, ease(t / (dur * 0.55)))
    yawn = bump(t, dur * 0.5, dur - 0.15)
    pose["sy"] = pose.get("sy", 1.0) + 0.12 * yawn
    if yawn > 0.3:
        pose["mouth"], pose["eyes"] = "open", "closed"
    return pose


# (文件名, 时长秒, 姿态函数)
ANIMATIONS = [
    ("待机", 4.0, idle),
    ("开心跳跃", 2.0, click_happy),
    ("害羞", 2.0, click_shy),
    ("被抓起来", 1.2, drag),
    ("撞晕了", 2.5, impact),
    ("左右摇摆", 3.0, sway),
    ("伸懒腰", 3.0, stretch),
    ("睡觉-开始", 2.0, sleep_start),
    ("睡觉-循环", 3.0, sleep_loop),
    ("睡觉-起来", 2.4, sleep_end),
]


def encode(name: str, dur: float, pose_fn) -> None:
    out = OUT / f"{name}.webm"
    cmd = [
        "ffmpeg", "-y", "-v", "error", "-f", "rawvideo", "-pix_fmt", "rgba", "-s", f"{W}x{H}", "-r", str(FPS), "-i", "-",
        "-c:v", "libvpx-vp9", "-pix_fmt", "yuva420p", "-b:v", "0", "-crf", "32", "-auto-alt-ref", "0", "-an", str(out),
    ]  # fmt: skip
    proc = subprocess.Popen(cmd, stdin=subprocess.PIPE)
    frames = round(dur * FPS)
    for i in range(frames):
        # 最后一帧按 t=0 画：保证首尾帧完全一致（循环段也因此无缝）
        t = 0.0 if i == frames - 1 and pose_fn not in (sleep_start, sleep_loop) else i / FPS
        proc.stdin.write(draw(pose_fn(t, dur)).tobytes())
    proc.stdin.close()
    if proc.wait() != 0:
        sys.exit(f"ffmpeg 编码失败：{name}")
    print(f"  {out.name}  {frames} 帧  {out.stat().st_size / 1024:.0f} KB")


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    for name, dur, fn in ANIMATIONS:
        encode(name, dur, fn)
    draw(STAND).save(OUT / "preview.png")


if __name__ == "__main__":
    main()
