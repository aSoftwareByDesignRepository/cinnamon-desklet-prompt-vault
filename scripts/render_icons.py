#!/usr/bin/env python3
# Copyright (C) 2026 Alexander Mäule <alex@software-by-design.de>
# SPDX-License-Identifier: AGPL-3.0-or-later
"""Render Prompt Vault icons for the FreeDesktop hicolor theme.

Sizes follow the system hicolor index (apps context) plus scalable SVG and
symbolic. PNGs are drawn with Cairo at each size so 16px stays readable
(no muddy downscale of a huge bitmap).
"""

from __future__ import annotations

import math
from pathlib import Path

import cairo

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "share" / "icons" / "hicolor"

# FreeDesktop / GNOME / Cinnamon apps sizes present in hicolor.
SIZES = (16, 22, 24, 32, 36, 48, 64, 72, 96, 128, 192, 256, 512)

# Colors — ChapterCheck ink stage + mint accent
BG_TOP = (0.082, 0.094, 0.125)  # #151820
BG_BOT = (0.039, 0.043, 0.055)  # #0a0b0e
SURFACE = (0.102, 0.114, 0.153)  # #1a1d27
SURFACE_2 = (0.133, 0.149, 0.196)  # #222632
MINT = (0.431, 0.941, 0.749)  # #6ef0bf
MINT_DEEP = (0.016, 0.094, 0.063)  # #041810
TEXT = (0.961, 0.969, 0.984)  # #f5f7fb
MUTED = (0.659, 0.702, 0.776)  # #a8b0c2
GOLD = (0.941, 0.753, 0.471)  # #f0c078
BORDER = (1.0, 1.0, 1.0, 0.12)


def _rounded_rect(cr: cairo.Context, x: float, y: float, w: float, h: float, r: float) -> None:
    r = min(r, w / 2, h / 2)
    cr.new_sub_path()
    cr.arc(x + w - r, y + r, r, -math.pi / 2, 0)
    cr.arc(x + w - r, y + h - r, r, 0, math.pi / 2)
    cr.arc(x + r, y + h - r, r, math.pi / 2, math.pi)
    cr.arc(x + r, y + r, r, math.pi, 3 * math.pi / 2)
    cr.close_path()


def draw_icon(cr: cairo.Context, size: int, *, symbolic: bool = False) -> None:
    """Draw into a square surface of `size` CSS pixels (already scaled by device scale)."""
    s = float(size)
    pad = s * (0.08 if size >= 48 else 0.06)
    tile = s - 2 * pad
    x0, y0 = pad, pad
    radius = tile * (0.22 if size >= 32 else 0.28)

    if symbolic:
        # Monochrome symbolic: filled silhouette for HighContrast / tray.
        cr.set_source_rgb(0.15, 0.15, 0.15)
        _rounded_rect(cr, x0, y0, tile, tile, radius)
        cr.fill()
        # Cut keyhole (destination-out)
        cr.set_operator(cairo.OPERATOR_CLEAR)
        cx, cy = x0 + tile * 0.55, y0 + tile * 0.42
        cr.arc(cx, cy, tile * 0.14, 0, 2 * math.pi)
        cr.fill()
        cr.rectangle(cx - tile * 0.04, cy, tile * 0.08, tile * 0.22)
        cr.fill()
        cr.set_operator(cairo.OPERATOR_OVER)
        return

    # Background tile with subtle vertical gradient
    _rounded_rect(cr, x0, y0, tile, tile, radius)
    grad = cairo.LinearGradient(x0, y0, x0, y0 + tile)
    grad.add_color_stop_rgb(0, *BG_TOP)
    grad.add_color_stop_rgb(1, *BG_BOT)
    cr.set_source(grad)
    cr.fill_preserve()
    cr.set_source_rgba(*BORDER)
    cr.set_line_width(max(1.0, s * 0.012))
    cr.stroke()

    # Inner “prompt card”
    inset = tile * (0.18 if size >= 48 else 0.16)
    cx = x0 + inset
    cy = y0 + inset * 0.95
    cw = tile - 2 * inset
    ch = tile - 2 * inset * 0.95
    card_r = cw * 0.12
    _rounded_rect(cr, cx, cy, cw, ch, card_r)
    cr.set_source_rgb(*SURFACE)
    cr.fill_preserve()
    cr.set_source_rgba(1, 1, 1, 0.10)
    cr.set_line_width(max(1.0, s * 0.01))
    cr.stroke()

    # Mint accent bar — clipped to the card so left corners stay rounded
    bar_w = max(2.5, cw * 0.11)
    cr.save()
    _rounded_rect(cr, cx, cy, cw, ch, card_r)
    cr.clip()
    cr.rectangle(cx, cy, bar_w, ch)
    cr.set_source_rgb(*MINT)
    cr.fill()
    cr.restore()

    # Text lines (simplify at tiny sizes)
    line_x = cx + bar_w + cw * 0.10
    line_right = cx + cw - cw * 0.10
    line_w = line_right - line_x
    if line_w > 2:
        n_lines = 3 if size >= 32 else 2
        gap = ch / (n_lines + 1.5)
        cr.set_source_rgb(*MUTED)
        for i in range(n_lines):
            ly = cy + gap * (i + 1.1)
            lw = line_w * (1.0 if i < n_lines - 1 else 0.62)
            thickness = max(1.2, s * 0.045)
            _rounded_rect(cr, line_x, ly - thickness / 2, lw, thickness, thickness / 2)
            cr.fill()

    # Mint “seal” / dial for ≥48 — identity mark
    if size >= 48:
        seal_r = tile * 0.11
        sx = x0 + tile - inset * 0.55 - seal_r
        sy = y0 + inset * 0.55 + seal_r
        cr.set_source_rgba(0, 0, 0, 0.35)
        cr.arc(sx + 1, sy + 1.5, seal_r, 0, 2 * math.pi)
        cr.fill()
        cr.set_source_rgb(*MINT)
        cr.arc(sx, sy, seal_r, 0, 2 * math.pi)
        cr.fill()
        cr.set_source_rgb(*MINT_DEEP)
        cr.arc(sx, sy, seal_r * 0.32, 0, 2 * math.pi)
        cr.fill()
        cr.rectangle(sx - seal_r * 0.12, sy, seal_r * 0.24, seal_r * 0.55)
        cr.fill()

    # Tiny gold spark only on large icons
    if size >= 96:
        gx = x0 + tile * 0.78
        gy = y0 + tile * 0.72
        cr.set_source_rgb(*GOLD)
        for ang in (0, math.pi / 2):
            cr.save()
            cr.translate(gx, gy)
            cr.rotate(ang)
            cr.move_to(0, -tile * 0.04)
            cr.line_to(tile * 0.012, 0)
            cr.line_to(0, tile * 0.04)
            cr.line_to(-tile * 0.012, 0)
            cr.close_path()
            cr.fill()
            cr.restore()


def write_png(path: Path, size: int, *, scale: int = 1, symbolic: bool = False) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    pixel = size * scale
    surface = cairo.ImageSurface(cairo.FORMAT_ARGB32, pixel, pixel)
    cr = cairo.Context(surface)
    if scale != 1:
        cr.scale(scale, scale)
    draw_icon(cr, size, symbolic=symbolic)
    surface.write_to_png(str(path))


def write_svg(path: Path) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    # Crisp vector twin of the Cairo design (viewBox 128).
    path.write_text(
        """\
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128" role="img" aria-label="Prompt Vault">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#151820"/>
      <stop offset="100%" stop-color="#0a0b0e"/>
    </linearGradient>
    <clipPath id="card">
      <rect x="28" y="26" width="72" height="76" rx="12"/>
    </clipPath>
  </defs>
  <rect x="8" y="8" width="112" height="112" rx="26" fill="url(#bg)" stroke="rgba(255,255,255,0.12)" stroke-width="1.5"/>
  <rect x="28" y="26" width="72" height="76" rx="12" fill="#1a1d27" stroke="rgba(255,255,255,0.10)" stroke-width="1"/>
  <g clip-path="url(#card)">
    <rect x="28" y="26" width="10" height="76" fill="#6ef0bf"/>
  </g>
  <rect x="48" y="42" width="42" height="6" rx="3" fill="#a8b0c2"/>
  <rect x="48" y="56" width="42" height="6" rx="3" fill="#a8b0c2"/>
  <rect x="48" y="70" width="26" height="6" rx="3" fill="#a8b0c2"/>
  <circle cx="96" cy="36" r="12" fill="#6ef0bf"/>
  <circle cx="96" cy="36" r="4" fill="#041810"/>
  <rect x="94.4" y="36" width="3.2" height="8" rx="1.5" fill="#041810"/>
  <path d="M86 92l2 4.2 4.6.5-3.4 3.1 1 4.5L86 102l-4.2 2.3 1-4.5-3.4-3.1 4.6-.5z" fill="#f0c078"/>
</svg>
""",
        encoding="utf-8",
    )


def write_symbolic_svg(path: Path) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        """\
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16">
  <path class="foreground" fill="#2e3436" d="M2 2.5A1.5 1.5 0 0 1 3.5 1h9A1.5 1.5 0 0 1 14 2.5v11a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 2 13.5v-11zM4 3v10h1.5V3H4zm3 2.25h5v1.25H7V5.25zm0 2.75h5V9.25H7V8zm0 2.75h3V12H7v-1.25z"/>
</svg>
""",
        encoding="utf-8",
    )


def main() -> None:
    # Clean previous apps icons (keep structure)
    for old in OUT.glob("*/apps/prompt-vault.png"):
        old.unlink(missing_ok=True)
    for old in OUT.glob("*@2/apps/prompt-vault.png"):
        old.unlink(missing_ok=True)

    write_svg(OUT / "scalable" / "apps" / "prompt-vault.svg")
    write_symbolic_svg(OUT / "symbolic" / "apps" / "prompt-vault-symbolic.svg")

    for size in SIZES:
        write_png(OUT / f"{size}x{size}" / "apps" / "prompt-vault.png", size)
        # HiDPI variants used by modern desktops
        write_png(
            OUT / f"{size}x{size}@2" / "apps" / "prompt-vault.png",
            size,
            scale=2,
        )

    # Symbolic raster fallback (48)
    write_png(OUT / "48x48" / "apps" / "prompt-vault-symbolic.png", 48, symbolic=True)

    # Drop legacy noisy master if present
    master = ROOT / "share" / "icons" / "prompt-vault-master.png"
    if master.is_file():
        master.unlink()

    print(f"Rendered {len(SIZES)} sizes (+ @2) + scalable + symbolic → {OUT}")


if __name__ == "__main__":
    main()
