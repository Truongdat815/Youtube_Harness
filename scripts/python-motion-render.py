#!/usr/bin/env python3
"""
YouTube Script Harness — Python Motion Graphics Scene Renderer (1920x1080 @ 30fps).

Reads a structured JSON scene spec (never executes LLM-generated code), extracts the
scene's real speech amplitude envelope via FFmpeg, and renders a smooth animated
explainer clip piped directly into FFmpeg (H.264 yuv420p) plus a crisp hero PNG frame.
"""

from __future__ import annotations

import argparse
import json
import math
import os
import struct
import subprocess
import sys
from pathlib import Path
from typing import Any

import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageFont

WIDTH = 1920
HEIGHT = 1080
FPS = 30

PALETTES = [
    # (bg_top, bg_bottom, accent_primary, accent_secondary, glow_rgb)
    ((10, 15, 32), (17, 30, 58), (56, 189, 248), (129, 140, 248), (56, 189, 248)),
    ((9, 22, 28), (15, 42, 48), (45, 212, 191), (56, 189, 248), (20, 184, 166)),
    ((18, 12, 34), (35, 20, 62), (192, 132, 252), (244, 114, 182), (168, 85, 247)),
    ((15, 20, 34), (32, 38, 58), (251, 191, 36), (56, 189, 248), (245, 158, 11)),
    ((11, 18, 36), (20, 35, 68), (96, 165, 250), (52, 211, 153), (59, 130, 246)),
    ((22, 14, 28), (44, 24, 48), (251, 113, 133), (251, 191, 36), (244, 63, 94)),
]


def ease_out_cubic(x: float) -> float:
    x = max(0.0, min(1.0, x))
    return 1.0 - (1.0 - x) ** 3


def ease_in_out_sine(x: float) -> float:
    x = max(0.0, min(1.0, x))
    return 0.5 - 0.5 * math.cos(math.pi * x)


def find_font(bold: bool = False, semibold: bool = False) -> str | None:
    if sys.platform == "win32":
        windir = os.environ.get("WINDIR", r"C:\Windows")
        fonts_dir = Path(windir) / "Fonts"
        names = (
            ["segoeuib.ttf", "arialbd.ttf", "calibrib.ttf", "tahomabd.ttf"]
            if bold
            else ["seguisb.ttf", "segoeui.ttf", "arial.ttf"]
            if semibold
            else ["segoeui.ttf", "arial.ttf", "calibri.ttf", "tahoma.ttf"]
        )
        for name in names:
            p = fonts_dir / name
            if p.is_file():
                return str(p)
    else:
        candidates = (
            [
                "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
                "/usr/share/fonts/truetype/noto/NotoSans-Bold.ttf",
                "/System/Library/Fonts/Supplemental/Arial Bold.ttf",
            ]
            if bold
            else [
                "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
                "/usr/share/fonts/truetype/noto/NotoSans-Regular.ttf",
                "/System/Library/Fonts/Supplemental/Arial.ttf",
            ]
        )
        for c in candidates:
            if Path(c).is_file():
                return c
    return None


def load_font(size: int, bold: bool = False, semibold: bool = False) -> ImageFont.FreeTypeFont | ImageFont.ImageFont:
    fp = find_font(bold=bold, semibold=semibold)
    if fp:
        try:
            return ImageFont.truetype(fp, size)
        except OSError:
            pass
    return ImageFont.load_default()


def wrap_text(draw: ImageDraw.ImageDraw, text: str, font: Any, max_width: int, max_lines: int = 3) -> list[str]:
    words = " ".join(str(text or "").split()).split(" ")
    if not words or words == [""]:
        return []
    lines: list[str] = []
    cur = words[0]
    for word in words[1:]:
        candidate = f"{cur} {word}"
        bbox = draw.textbbox((0, 0), candidate, font=font)
        if (bbox[2] - bbox[0]) <= max_width:
            cur = candidate
        else:
            lines.append(cur)
            cur = word
            if len(lines) >= max_lines - 1:
                break
    remaining_idx = sum(len(l.split(" ")) for l in lines)
    tail = " ".join(words[remaining_idx:]) if len(lines) == max_lines - 1 else cur
    if tail:
        # Truncate gracefully if still too wide on final line
        while tail and (draw.textbbox((0, 0), tail, font=font)[2] - draw.textbbox((0, 0), tail, font=font)[0]) > max_width:
            parts = tail.split(" ")
            if len(parts) <= 1:
                tail = tail[:-2] + "…"
                break
            tail = " ".join(parts[:-1]) + "…"
        lines.append(tail)
    return lines[:max_lines]


def extract_audio_envelope(audio_path: str | None, total_frames: int, ffmpeg_bin: str) -> np.ndarray:
    """Extracts per-frame normalized speech RMS energy (0..1) from the scene audio."""
    if not audio_path or not Path(audio_path).is_file():
        t = np.linspace(0, total_frames / FPS, total_frames, endpoint=False)
        return 0.35 + 0.25 * np.abs(np.sin(t * 4.2))
    sample_rate = 3000
    try:
        proc = subprocess.run(
            [
                ffmpeg_bin,
                "-hide_banner",
                "-loglevel",
                "error",
                "-i",
                audio_path,
                "-ac",
                "1",
                "-ar",
                str(sample_rate),
                "-f",
                "s16le",
                "pipe:1",
            ],
            capture_output=True,
            timeout=20,
            check=False,
        )
        raw = proc.stdout
        if len(raw) < 4:
            raise ValueError("empty pcm")
        pcm = np.frombuffer(raw[: len(raw) - (len(raw) % 2)], dtype=np.int16).astype(np.float32) / 32768.0
        samples_per_frame = max(1, sample_rate // FPS)
        env = np.zeros(total_frames, dtype=np.float32)
        for f in range(total_frames):
            s0 = f * samples_per_frame
            s1 = min(len(pcm), s0 + samples_per_frame)
            if s0 < len(pcm) and s1 > s0:
                seg = pcm[s0:s1]
                env[f] = float(np.sqrt(np.mean(seg * seg)))
        peak = float(np.percentile(env, 96)) if len(env) > 0 else 0.0
        if peak > 1e-4:
            env = np.clip(env / peak, 0.0, 1.0)
        # Temporal smoothing so bars move organically instead of jittering
        smoothed = np.zeros_like(env)
        cur = 0.0
        for i in range(total_frames):
            target = float(env[i])
            alpha = 0.42 if target > cur else 0.22
            cur = cur + alpha * (target - cur)
            smoothed[i] = cur
        return smoothed
    except Exception:
        t = np.linspace(0, total_frames / FPS, total_frames, endpoint=False)
        return (0.30 + 0.25 * np.abs(np.sin(t * 4.5))).astype(np.float32)


def make_base_gradient(top_rgb: tuple[int, int, int], bot_rgb: tuple[int, int, int]) -> Image.Image:
    y = np.linspace(0.0, 1.0, HEIGHT, dtype=np.float32)[:, None]
    x = np.linspace(0.0, 1.0, WIDTH, dtype=np.float32)[None, :]
    mix = np.clip(0.78 * y + 0.22 * x, 0.0, 1.0)
    arr = np.zeros((HEIGHT, WIDTH, 3), dtype=np.uint8)
    for c in range(3):
        arr[:, :, c] = np.clip(top_rgb[c] * (1.0 - mix) + bot_rgb[c] * mix, 0, 255).astype(np.uint8)
    img = Image.fromarray(arr, mode="RGB").convert("RGBA")

    # Subtle dot matrix overlay
    grid = Image.new("RGBA", (WIDTH, HEIGHT), (0, 0, 0, 0))
    gd = ImageDraw.Draw(grid)
    for gx in range(48, WIDTH, 64):
        for gy in range(48, HEIGHT, 64):
            gd.ellipse((gx - 1, gy - 1, gx + 1, gy + 1), fill=(255, 255, 255, 16))
    return Image.alpha_composite(img, grid)


def make_glow_orb(radius: int, rgb: tuple[int, int, int], alpha: int) -> Image.Image:
    size = radius * 2
    orb = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    d = ImageDraw.Draw(orb)
    inset = radius // 3
    d.ellipse((inset, inset, size - inset, size - inset), fill=(rgb[0], rgb[1], rgb[2], alpha))
    return orb.filter(ImageFilter.GaussianBlur(radius=radius // 3))


def blend_layer_with_alpha(base: Image.Image, layer: Image.Image, opacity: float, dx: int = 0, dy: int = 0) -> None:
    if opacity <= 0.01:
        return
    if opacity < 0.99:
        r, g, b, a = layer.split()
        a = a.point(lambda p: int(p * opacity))
        mod = Image.merge("RGBA", (r, g, b, a))
    else:
        mod = layer
    base.alpha_composite(mod, dest=(dx, dy))


def build_key_point_cards(
    points: list[str],
    accent1: tuple[int, int, int],
    accent2: tuple[int, int, int],
    font_num: Any,
    font_body: Any,
) -> list[tuple[int, int, Image.Image]]:
    cards: list[tuple[int, int, Image.Image]] = []
    card_w = 1040
    card_h = 122
    start_x = 84
    start_y = 330
    gap = 22
    max_items = min(4, len(points))
    for idx in range(max_items):
        layer = Image.new("RGBA", (card_w, card_h), (0, 0, 0, 0))
        d = ImageDraw.Draw(layer)
        d.rounded_rectangle(
            (0, 0, card_w - 1, card_h - 1),
            radius=22,
            fill=(15, 23, 42, 185),
            outline=(accent1[0], accent1[1], accent1[2], 95),
            width=2,
        )
        # Left vertical accent bar
        d.rounded_rectangle((14, 22, 22, card_h - 22), radius=4, fill=(accent1[0], accent1[1], accent1[2], 235))
        # Number badge
        badge_x, badge_y, badge_s = 40, 31, 60
        d.rounded_rectangle(
            (badge_x, badge_y, badge_x + badge_s, badge_y + badge_s),
            radius=16,
            fill=(accent2[0], accent2[1], accent2[2], 50),
            outline=(accent1[0], accent1[1], accent1[2], 180),
            width=2,
        )
        num_str = f"{idx + 1:02d}"
        nb = d.textbbox((0, 0), num_str, font=font_num)
        d.text(
            (badge_x + (badge_s - (nb[2] - nb[0])) // 2, badge_y + (badge_s - (nb[3] - nb[1])) // 2 - 4),
            num_str,
            font=font_num,
            fill=(248, 250, 252, 255),
        )
        # Wrapped bullet text
        lines = wrap_text(d, points[idx], font_body, card_w - 148, max_lines=2)
        total_text_h = len(lines) * 38
        ty = (card_h - total_text_h) // 2 - 4
        for line in lines:
            d.text((122, ty), line, font=font_body, fill=(241, 245, 249, 255))
            ty += 38
        cards.append((start_x, start_y + idx * (card_h + gap), layer))
    return cards


def derive_points_from_scene(spec: dict[str, Any]) -> list[str]:
    pts = [str(p).strip() for p in (spec.get("keyPoints") or []) if str(p).strip()]
    if pts:
        return pts[:4]
    # Fallback: split narration into up to 3 concise highlights
    narration = str(spec.get("narration") or "").strip()
    raw_sentences = [s.strip() for s in narration.replace("!", ".").replace("?", ".").split(".") if len(s.strip()) > 8]
    if raw_sentences:
        return raw_sentences[:3]
    cue = str(spec.get("visualCue") or "").strip()
    return [cue] if cue else ["Nội dung kiểm chứng nguồn gốc rõ ràng"]


def load_cover_image(image_path: str | None, scale_factor: float = 1.12) -> Image.Image | None:
    """Loads an AI scene image and scales+center-crops it to cover (WIDTH*scale, HEIGHT*scale)."""
    if not image_path or not Path(image_path).is_file():
        return None
    try:
        src = Image.open(image_path).convert("RGB")
        target_w = int(round(WIDTH * scale_factor))
        target_h = int(round(HEIGHT * scale_factor))
        src_ratio = src.width / max(1, src.height)
        tgt_ratio = target_w / target_h
        if src_ratio > tgt_ratio:
            new_h = target_h
            new_w = int(round(target_h * src_ratio))
        else:
            new_w = target_w
            new_h = int(round(target_w / src_ratio))
        resized = src.resize((new_w, new_h), Image.Resampling.LANCZOS)
        left = max(0, (new_w - target_w) // 2)
        top = max(0, (new_h - target_h) // 2)
        return resized.crop((left, top, left + target_w, top + target_h))
    except Exception:
        return None


def make_bottom_vignette(height: int = 340, max_alpha: int = 210) -> Image.Image:
    """Smooth dark gradient at the bottom edge so burned-in Vietnamese subtitles pop over any AI image."""
    grad = np.linspace(0.0, 1.0, height, dtype=np.float32)[:, None]
    alpha = np.clip((grad ** 1.45) * max_alpha, 0, 255).astype(np.uint8)
    rgba = np.zeros((height, WIDTH, 4), dtype=np.uint8)
    rgba[:, :, 0] = 6
    rgba[:, :, 1] = 10
    rgba[:, :, 2] = 20
    rgba[:, :, 3] = alpha
    return Image.fromarray(rgba, mode="RGBA")


def ken_burns_frame(cover_img: Image.Image, progress: float, scene_index: int) -> Image.Image:
    """Renders a smooth 1920x1080 Ken Burns camera motion crop from an oversized cover image."""
    p = ease_in_out_sine(progress)
    cw, ch = cover_img.width, cover_img.height
    mode = scene_index % 4
    if mode == 0:
        # Gentle zoom-in from full cover toward center
        zoom = 1.0 + 0.08 * p
        crop_w = cw / zoom
        crop_h = ch / zoom
        cx = cw * 0.5
        cy = ch * 0.5
    elif mode == 1:
        # Gentle zoom-out from slightly closer crop
        zoom = 1.08 - 0.08 * p
        crop_w = cw / zoom
        crop_h = ch / zoom
        cx = cw * 0.5
        cy = ch * 0.5
    elif mode == 2:
        # Slow pan left -> right with slight zoom
        zoom = 1.06
        crop_w = cw / zoom
        crop_h = ch / zoom
        margin_x = max(0.0, (cw - crop_w) * 0.45)
        cx = cw * 0.5 - margin_x + (2.0 * margin_x * p)
        cy = ch * 0.5
    else:
        # Slow pan right -> left with slight zoom
        zoom = 1.06
        crop_w = cw / zoom
        crop_h = ch / zoom
        margin_x = max(0.0, (cw - crop_w) * 0.45)
        cx = cw * 0.5 + margin_x - (2.0 * margin_x * p)
        cy = ch * 0.5

    x0 = max(0.0, min(cw - crop_w, cx - crop_w * 0.5))
    y0 = max(0.0, min(ch - crop_h, cy - crop_h * 0.5))
    box = (int(round(x0)), int(round(y0)), int(round(x0 + crop_w)), int(round(y0 + crop_h)))
    return cover_img.crop(box).resize((WIDTH, HEIGHT), Image.Resampling.BILINEAR).convert("RGBA")


def render_scene(spec: dict[str, Any], out_clip_path: str, preview_png_path: str | None, ffmpeg_bin: str) -> None:
    duration_sec = max(0.5, float(spec.get("durationSec", 5.0)))
    total_frames = max(15, int(round(duration_sec * FPS)))
    scene_index = int(spec.get("sceneIndex", 0))
    total_scenes = max(1, int(spec.get("totalScenes", 1)))
    scene_id = str(spec.get("sceneId", f"S{scene_index + 1:02d}"))
    topic = str(spec.get("topic", "YouTube Script Harness"))
    heading = str(spec.get("heading") or spec.get("purpose") or topic).strip()
    visual_cue = str(spec.get("visualCue") or "").strip()
    audio_path = spec.get("audioPath")
    scene_start_sec = float(spec.get("sceneStartSec", 0.0))
    total_video_sec = max(duration_sec, float(spec.get("totalVideoDurationSec", duration_sec)))
    cues = spec.get("subtitleCues") or []
    image_path = spec.get("imagePath")

    bg_top, bg_bot, accent1, accent2, glow_rgb = PALETTES[scene_index % len(PALETTES)]
    cover_image = load_cover_image(image_path)
    has_ai_image = cover_image is not None
    bottom_vignette = make_bottom_vignette() if has_ai_image else None
    base_bg = None if has_ai_image else make_base_gradient(bg_top, bg_bot)
    orb_a = None if has_ai_image else make_glow_orb(340, glow_rgb, 68)
    orb_b = None if has_ai_image else make_glow_orb(280, accent2, 54)

    font_badge = load_font(22, bold=True)
    font_topic = load_font(24, semibold=True)
    font_heading = load_font(46, bold=True)
    font_num = load_font(24, bold=True)
    font_body = load_font(28, semibold=True)
    font_sub = load_font(34, bold=True)
    font_small = load_font(20, semibold=True)
    font_big_id = load_font(76, bold=True)

    # Pre-render static header bar
    header_layer = Image.new("RGBA", (WIDTH, 110), (0, 0, 0, 0))
    hd = ImageDraw.Draw(header_layer)
    badge_text = f"CẢNH {scene_index + 1:02d} / {total_scenes:02d}  •  {scene_id}"
    bb = hd.textbbox((0, 0), badge_text, font=font_badge)
    badge_w = (bb[2] - bb[0]) + 56
    hd.rounded_rectangle(
        (84, 34, 84 + badge_w, 78),
        radius=22,
        fill=(accent1[0], accent1[1], accent1[2], 36),
        outline=(accent1[0], accent1[1], accent1[2], 185),
        width=2,
    )
    hd.ellipse((104, 50, 116, 62), fill=(accent1[0], accent1[1], accent1[2], 255))
    hd.text((126, 43), badge_text, font=font_badge, fill=(224, 242, 254, 255))
    topic_lines = wrap_text(hd, topic, font_topic, WIDTH - 84 - badge_w - 280, max_lines=1)
    if topic_lines:
        hd.text((84 + badge_w + 26, 43), topic_lines[0], font=font_topic, fill=(148, 163, 184, 235))

    # Pre-render heading block
    heading_layer = Image.new("RGBA", (1080, 175), (0, 0, 0, 0))
    head_d = ImageDraw.Draw(heading_layer)
    h_lines = wrap_text(head_d, heading, font_heading, 1040, max_lines=2)
    hy = 8
    for hl in h_lines:
        head_d.text((2, hy + 2), hl, font=font_heading, fill=(0, 0, 0, 120))
        head_d.text((0, hy), hl, font=font_heading, fill=(255, 255, 255, 255))
        hy += 58
    # Glowing underline under heading
    head_d.rounded_rectangle((0, hy + 8, 140, hy + 14), radius=3, fill=(accent1[0], accent1[1], accent1[2], 255))
    head_d.rounded_rectangle((150, hy + 8, 210, hy + 14), radius=3, fill=(accent2[0], accent2[1], accent2[2], 190))

    # Pre-render key-point cards
    points = derive_points_from_scene(spec)
    point_cards = build_key_point_cards(points, accent1, accent2, font_num, font_body)

    # Pre-render right-side panel frame
    panel_x, panel_y, panel_w, panel_h = 1188, 145, 648, 680
    panel_base = Image.new("RGBA", (panel_w, panel_h), (0, 0, 0, 0))
    pd = ImageDraw.Draw(panel_base)
    pd.rounded_rectangle(
        (0, 0, panel_w - 1, panel_h - 1),
        radius=28,
        fill=(15, 23, 42, 168),
        outline=(accent1[0], accent1[1], accent1[2], 80),
        width=2,
    )
    cue_lines = wrap_text(pd, visual_cue or heading, font_small, panel_w - 72, max_lines=3)
    cy = 420
    for cl in cue_lines:
        cb = pd.textbbox((0, 0), cl, font=font_small)
        pd.text(((panel_w - (cb[2] - cb[0])) // 2, cy), cl, font=font_small, fill=(203, 213, 225, 230))
        cy += 30

    # Pre-render subtitle cards (one per cue so per-frame work is near zero!)
    rendered_subs: list[tuple[float, float, Image.Image]] = []
    for cue in cues:
        c_start = max(0.0, float(cue.get("startSec", 0.0)) - scene_start_sec)
        c_end = max(c_start + 0.1, float(cue.get("endSec", duration_sec)) - scene_start_sec)
        c_text = str(cue.get("text") or "").strip()
        if not c_text:
            continue
        sub_img = Image.new("RGBA", (WIDTH - 168, 132), (0, 0, 0, 0))
        sd = ImageDraw.Draw(sub_img)
        s_lines = wrap_text(sd, c_text, font_sub, WIDTH - 260, max_lines=2)
        if not s_lines:
            continue
        line_widths = [sd.textbbox((0, 0), ln, font=font_sub)[2] - sd.textbbox((0, 0), ln, font=font_sub)[0] for ln in s_lines]
        box_w = min(WIDTH - 180, max(line_widths) + 84)
        box_h = 34 + len(s_lines) * 44
        bx0 = (sub_img.width - box_w) // 2
        by0 = (sub_img.height - box_h) // 2
        sd.rounded_rectangle(
            (bx0, by0, bx0 + box_w, by0 + box_h),
            radius=20,
            fill=(6, 10, 22, 212),
            outline=(accent1[0], accent1[1], accent1[2], 125),
            width=2,
        )
        ty = by0 + 14
        for ln, lw in zip(s_lines, line_widths):
            tx = (sub_img.width - lw) // 2
            sd.text((tx + 2, ty + 2), ln, font=font_sub, fill=(0, 0, 0, 175))
            sd.text((tx, ty), ln, font=font_sub, fill=(255, 255, 255, 255))
            ty += 44
        rendered_subs.append((c_start, c_end, sub_img))

    # Extract real speech amplitude envelope
    envelope = extract_audio_envelope(audio_path, total_frames, ffmpeg_bin)

    # Floating particle seeds (deterministic per scene)
    rng = np.random.default_rng(seed=1009 + scene_index * 73)
    particles = [
        (
            float(rng.uniform(40, WIDTH - 40)),
            float(rng.uniform(40, HEIGHT - 40)),
            float(rng.uniform(18, 48)),
            float(rng.uniform(2.5, 6.5)),
            float(rng.uniform(0, 2 * math.pi)),
        )
        for _ in range(22)
    ]

    out_path = Path(out_clip_path)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    tmp_out = out_path.with_suffix(".tmp.mp4")

    ffmpeg_cmd = [
        ffmpeg_bin,
        "-hide_banner",
        "-loglevel",
        "error",
        "-y",
        "-f",
        "rawvideo",
        "-vcodec",
        "rawvideo",
        "-pix_fmt",
        "rgb24",
        "-s",
        f"{WIDTH}x{HEIGHT}",
        "-r",
        str(FPS),
        "-i",
        "pipe:0",
        "-c:v",
        "libx264",
        "-preset",
        "fast",
        "-crf",
        "20",
        "-pix_fmt",
        "yuv420p",
        "-movflags",
        "+faststart",
        str(tmp_out),
    ]

    proc = subprocess.Popen(ffmpeg_cmd, stdin=subprocess.PIPE, stderr=subprocess.PIPE)
    assert proc.stdin is not None
    preview_frame_idx = min(total_frames - 1, max(12, int(total_frames * 0.42)))
    preview_saved = False

    try:
        for f in range(total_frames):
            t = f / FPS
            energy = float(envelope[f])

            if has_ai_image and cover_image is not None:
                # Cinematic full-screen AI image with Ken Burns camera motion + subtle bottom vignette + minimal HUD
                frame = ken_burns_frame(cover_image, f / max(1, total_frames - 1), scene_index)
                if bottom_vignette is not None:
                    frame.alpha_composite(bottom_vignette, dest=(0, HEIGHT - bottom_vignette.height))
                draw = ImageDraw.Draw(frame)

                # Compact translucent scene badge (top-left)
                hdr_alpha = ease_out_cubic(t / 0.35)
                pill_text = f"CẢNH {scene_index + 1:02d}/{total_scenes:02d}"
                pb = draw.textbbox((0, 0), pill_text, font=font_badge)
                pw = (pb[2] - pb[0]) + 44
                draw.rounded_rectangle(
                    (48, 36, 48 + pw, 76),
                    radius=20,
                    fill=(6, 10, 22, int(165 * hdr_alpha)),
                    outline=(accent1[0], accent1[1], accent1[2], int(170 * hdr_alpha)),
                    width=2,
                )
                draw.ellipse((64, 51, 74, 61), fill=(accent1[0], accent1[1], accent1[2], int(255 * hdr_alpha)))
                draw.text((82, 43), pill_text, font=font_badge, fill=(241, 245, 249, int(245 * hdr_alpha)))

                # Minimal 12-bar voice-reactive visualizer pill (top-right)
                num_mini = 12
                mb_w, mb_gap = 6, 5
                mini_total_w = num_mini * mb_w + (num_mini - 1) * mb_gap
                pill_x0 = WIDTH - 48 - mini_total_w - 32
                draw.rounded_rectangle(
                    (pill_x0, 36, WIDTH - 48, 76),
                    radius=20,
                    fill=(6, 10, 22, int(165 * hdr_alpha)),
                    outline=(accent1[0], accent1[1], accent1[2], int(120 * hdr_alpha)),
                    width=1,
                )
                for bi in range(num_mini):
                    norm_pos = abs((bi / (num_mini - 1)) - 0.5) * 2.0
                    bell = 1.0 - 0.5 * (norm_pos ** 1.5)
                    wave = 0.55 + 0.45 * math.sin(t * 12.0 + bi * 0.75)
                    bh = int(6 + 22 * energy * bell * wave)
                    bx = pill_x0 + 16 + bi * (mb_w + mb_gap)
                    by_mid = 56
                    draw.rounded_rectangle(
                        (bx, by_mid - bh // 2, bx + mb_w, by_mid + bh // 2),
                        radius=3,
                        fill=(accent1[0], accent1[1], accent1[2], int(235 * hdr_alpha)),
                    )
            else:
                assert base_bg is not None and orb_a is not None and orb_b is not None
                frame = base_bg.copy()

                # 1. Drifting ambient glow orbs
                ox1 = int(280 + 180 * math.sin(t * 0.45 + scene_index)) - orb_a.width // 2
                oy1 = int(260 + 110 * math.cos(t * 0.35)) - orb_a.height // 2
                ox2 = int(1520 + 140 * math.cos(t * 0.5 + 1.2)) - orb_b.width // 2
                oy2 = int(520 + 130 * math.sin(t * 0.42)) - orb_b.height // 2
                frame.alpha_composite(orb_a, dest=(max(-300, ox1), max(-300, oy1)))
                frame.alpha_composite(orb_b, dest=(max(-300, ox2), max(-300, oy2)))

                draw = ImageDraw.Draw(frame)

                # 2. Gentle floating particles
                for px0, py0, speed, rad, phase in particles:
                    py = (py0 - t * speed) % HEIGHT
                    px = (px0 + 22.0 * math.sin(t * 0.8 + phase)) % WIDTH
                    a_p = int(42 + 38 * (0.5 + 0.5 * math.sin(t * 1.6 + phase)))
                    draw.ellipse((px - rad, py - rad, px + rad, py + rad), fill=(accent1[0], accent1[1], accent1[2], a_p))

                # 3. Header + live clock
                hdr_alpha = ease_out_cubic(t / 0.35)
                blend_layer_with_alpha(frame, header_layer, hdr_alpha, 0, 0)
                elapsed_global = scene_start_sec + t
                clock_str = f"{int(elapsed_global // 60):02d}:{int(elapsed_global % 60):02d} / {int(total_video_sec // 60):02d}:{int(total_video_sec % 60):02d}"
                cb = draw.textbbox((0, 0), clock_str, font=font_topic)
                draw.text((WIDTH - 84 - (cb[2] - cb[0]), 43), clock_str, font=font_topic, fill=(148, 163, 184, int(235 * hdr_alpha)))

                # 4. Animated Heading (slide in from left)
                h_prog = ease_out_cubic(t / 0.55)
                blend_layer_with_alpha(frame, heading_layer, h_prog, int(84 - 44 * (1.0 - h_prog)), 138)

                # 5. Staggered Animated Key-Point Cards
                n_cards = len(point_cards)
                for idx, (cx, cy_card, card_img) in enumerate(point_cards):
                    reveal_t = 0.45 + idx * min(2.2, max(0.75, (duration_sec * 0.58) / max(1, n_cards)))
                    c_prog = ease_out_cubic((t - reveal_t) / 0.50)
                    if c_prog > 0.01:
                        slide_y = int(32 * (1.0 - c_prog))
                        blend_layer_with_alpha(frame, card_img, c_prog, cx, cy_card + slide_y)

                # 6. Right-Side Animated Visual + Live Audio-Reactive Equalizer Panel
                p_prog = ease_out_cubic((t - 0.15) / 0.55)
                if p_prog > 0.01:
                    blend_layer_with_alpha(frame, panel_base, p_prog, panel_x, panel_y + int(24 * (1.0 - p_prog)))

                    # Animated orbital rings reacting to voice energy
                    rcx = panel_x + panel_w // 2
                    rcy = panel_y + 215
                    pulse = int(14 * energy)
                    r_outer = 138 + pulse
                    r_mid = 104 + int(pulse * 0.65)
                    rot_deg = (t * 42.0) % 360.0
                    draw.ellipse(
                        (rcx - r_outer, rcy - r_outer, rcx + r_outer, rcy + r_outer),
                        outline=(accent1[0], accent1[1], accent1[2], int(75 * p_prog)),
                        width=3,
                    )
                    draw.arc(
                        (rcx - r_outer, rcy - r_outer, rcx + r_outer, rcy + r_outer),
                        start=rot_deg,
                        end=rot_deg + 115,
                        fill=(accent1[0], accent1[1], accent1[2], int(235 * p_prog)),
                        width=6,
                    )
                    draw.arc(
                        (rcx - r_mid, rcy - r_mid, rcx + r_mid, rcy + r_mid),
                        start=-rot_deg * 1.4,
                        end=-rot_deg * 1.4 + 140,
                        fill=(accent2[0], accent2[1], accent2[2], int(220 * p_prog)),
                        width=5,
                    )
                    # Orbiting dot
                    rad_ang = math.radians(rot_deg + 115)
                    dx_dot = rcx + r_outer * math.cos(rad_ang)
                    dy_dot = rcy + r_outer * math.sin(rad_ang)
                    draw.ellipse((dx_dot - 8, dy_dot - 8, dx_dot + 8, dy_dot + 8), fill=(255, 255, 255, int(245 * p_prog)))
                    # Center glowing circle + Scene ID
                    draw.ellipse(
                        (rcx - 76, rcy - 76, rcx + 76, rcy + 76),
                        fill=(accent1[0], accent1[1], accent1[2], int((38 + 30 * energy) * p_prog)),
                        outline=(accent1[0], accent1[1], accent1[2], int(185 * p_prog)),
                        width=2,
                    )
                    id_b = draw.textbbox((0, 0), scene_id, font=font_big_id)
                    draw.text(
                        (rcx - (id_b[2] - id_b[0]) // 2, rcy - (id_b[3] - id_b[1]) // 2 - 12),
                        scene_id,
                        font=font_big_id,
                        fill=(248, 250, 252, int(255 * p_prog)),
                    )

                    # 28-bar real audio-reactive waveform visualizer
                    num_bars = 28
                    bar_w = 10
                    bar_gap = 8
                    total_bw = num_bars * bar_w + (num_bars - 1) * bar_gap
                    bx_start = panel_x + (panel_w - total_bw) // 2
                    by_base = panel_y + panel_h - 46
                    for bi in range(num_bars):
                        norm_pos = abs((bi / (num_bars - 1)) - 0.5) * 2.0  # 0 at center, 1 at edge
                        bell = 1.0 - 0.58 * (norm_pos ** 1.6)
                        wave = 0.55 + 0.45 * math.sin(t * 11.5 + bi * 0.65)
                        bar_h = int(12 + (88 * energy * bell * wave) + 10 * bell * (0.5 + 0.5 * math.sin(t * 3.0 + bi)))
                        bx = bx_start + bi * (bar_w + bar_gap)
                        mix_c = bi / max(1, num_bars - 1)
                        col = (
                            int(accent1[0] * (1.0 - mix_c) + accent2[0] * mix_c),
                            int(accent1[1] * (1.0 - mix_c) + accent2[1] * mix_c),
                            int(accent1[2] * (1.0 - mix_c) + accent2[2] * mix_c),
                            int(235 * p_prog),
                        )
                        draw.rounded_rectangle((bx, by_base - bar_h, bx + bar_w, by_base), radius=5, fill=col)

            # 7. Dynamic Burned-In Vietnamese Subtitles
            for cs, ce, sub_img in rendered_subs:
                if cs <= t <= ce + 0.08:
                    fade_in = min(1.0, (t - cs) / 0.14) if t >= cs else 1.0
                    fade_out = min(1.0, (ce + 0.08 - t) / 0.12) if t > ce - 0.04 else 1.0
                    sub_alpha = max(0.0, min(1.0, min(fade_in, fade_out)))
                    blend_layer_with_alpha(frame, sub_img, sub_alpha, 84, 892)
                    break

            # 8. Smooth bottom video progress bar
            bar_y = HEIGHT - 12
            draw.rectangle((0, bar_y, WIDTH, HEIGHT), fill=(15, 23, 42, 220))
            prog_ratio = max(0.0, min(1.0, (scene_start_sec + t) / total_video_sec))
            prog_w = int(WIDTH * prog_ratio)
            if prog_w > 0:
                draw.rectangle((0, bar_y, prog_w, HEIGHT), fill=(accent1[0], accent1[1], accent1[2], 255))

            # 9. Smooth scene fade-in & fade-out transition
            rgb = frame.convert("RGB")
            fade = 1.0
            if t < 0.30:
                fade = ease_in_out_sine(t / 0.30)
            elif duration_sec - t < 0.25:
                fade = ease_in_out_sine((duration_sec - t) / 0.25)

            if fade < 0.995:
                arr = (np.asarray(rgb, dtype=np.float32) * fade).astype(np.uint8)
                raw_bytes = arr.tobytes()
            else:
                raw_bytes = rgb.tobytes()

            if preview_png_path and not preview_saved and f == preview_frame_idx:
                Path(preview_png_path).parent.mkdir(parents=True, exist_ok=True)
                rgb.save(preview_png_path, format="PNG")
                preview_saved = True

            proc.stdin.write(raw_bytes)

        proc.stdin.close()
        stderr_bytes = proc.stderr.read() if proc.stderr else b""
        ret = proc.wait(timeout=60)
        if ret != 0:
            err_msg = stderr_bytes.decode("utf-8", errors="replace")[-500:]
            raise RuntimeError(f"FFmpeg encode failed (exit {ret}): {err_msg}")
        os.replace(tmp_out, out_path)
    finally:
        if proc.stdin and not proc.stdin.closed:
            try:
                proc.stdin.close()
            except OSError:
                pass
        if proc.poll() is None:
            proc.kill()
            proc.wait()
        if tmp_out.exists():
            try:
                tmp_out.unlink()
            except OSError:
                pass


def main() -> int:
    parser = argparse.ArgumentParser(description="Render an animated 1080p30 scene clip from JSON spec.")
    parser.add_argument("--spec", required=True, help="Path to UTF-8 scene JSON spec file")
    parser.add_argument("--out", required=True, help="Output MP4 clip path")
    parser.add_argument("--preview", required=False, help="Optional preview PNG output path")
    parser.add_argument("--ffmpeg", default="ffmpeg", help="Path to ffmpeg executable")
    args = parser.parse_args()

    with open(args.spec, "r", encoding="utf-8") as fh:
        spec = json.load(fh)
    render_scene(spec, args.out, args.preview, args.ffmpeg)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
