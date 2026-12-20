"""Generate the LlamaHerd app icon source (pure Python, no external deps).

Outputs a 512x512 RGBA PNG with an analytic anti-aliased rounded-square
gradient background and a white "LH" monogram. Then run `pnpm tauri icon`
on the generated file to produce every platform icon size.
"""

from __future__ import annotations

import math
import struct
import sys
import zlib
from pathlib import Path

SIZE = 512


def clamp(v: float, lo: float = 0.0, hi: float = 1.0) -> float:
    return lo if v < lo else hi if v > hi else v


def rounded_rect_dist(x: float, y: float, x0: float, y0: float, x1: float, y1: float, r: float) -> float:
    """Signed distance to a rounded rectangle (negative inside)."""
    cx = (x0 + x1) / 2.0
    cy = (y0 + y1) / 2.0
    hx = (x1 - x0) / 2.0 - r
    hy = (y1 - y0) / 2.0 - r
    dx = abs(x - cx) - hx
    dy = abs(y - cy) - hy
    ax = max(dx, 0.0)
    ay = max(dy, 0.0)
    return math.hypot(ax, ay) + min(max(dx, dy), 0.0) - r


def coverage(dist: float) -> float:
    return clamp(0.5 - dist)


# Monogram rectangles: (x0, y0, x1, y1, radius)
MARK = [
    # L
    (108, 136, 156, 376, 16),
    (108, 328, 216, 376, 16),
    # H
    (244, 136, 292, 376, 16),
    (356, 136, 404, 376, 16),
    (292, 232, 356, 280, 14),
]

BG_TOP = (99, 102, 241)     # indigo-500
BG_BOTTOM = (109, 40, 217)  # violet-700
BG_LEFT = (124, 58, 237)    # violet-600


def sample(x: float, y: float) -> tuple[int, int, int, int]:
    bg_cov = coverage(rounded_rect_dist(x, y, 0.0, 0.0, SIZE, SIZE, 116.0))
    if bg_cov <= 0.0:
        return (0, 0, 0, 0)

    # Diagonal + horizontal blend for a soft gradient.
    t = clamp((x / SIZE) * 0.4 + (y / SIZE) * 0.6)
    u = clamp(x / SIZE)
    r = BG_TOP[0] * (1 - t) + BG_BOTTOM[0] * t
    g = BG_TOP[1] * (1 - t) + BG_BOTTOM[1] * t
    b = BG_TOP[2] * (1 - t) + BG_BOTTOM[2] * t
    r = r * (1 - u * 0.35) + BG_LEFT[0] * u * 0.35
    g = g * (1 - u * 0.35) + BG_LEFT[1] * u * 0.35
    b = b * (1 - u * 0.35) + BG_LEFT[2] * u * 0.35

    mark_cov = 0.0
    for x0, y0, x1, y1, rad in MARK:
        d = rounded_rect_dist(x, y, x0, y0, x1, y1, rad)
        c = coverage(d)
        if c > mark_cov:
            mark_cov = c

    # Soft drop shadow under the monogram.
    shadow = 0.0
    for x0, y0, x1, y1, rad in MARK:
        d = rounded_rect_dist(x, y + 10.0, x0, y0, x1, y1, rad)
        c = clamp((-d) / 18.0)
        if c > shadow:
            shadow = c
    r = r * (1 - 0.18 * shadow)
    g = g * (1 - 0.18 * shadow)
    b = b * (1 - 0.18 * shadow)

    r = r * (1 - mark_cov) + 255.0 * mark_cov
    g = g * (1 - mark_cov) + 255.0 * mark_cov
    b = b * (1 - mark_cov) + 255.0 * mark_cov
    return (round(r), round(g), round(b), round(255 * bg_cov))


def write_png(path: Path, width: int, height: int, rows: list[bytes]) -> None:
    def chunk(tag: bytes, data: bytes) -> bytes:
        payload = tag + data
        return struct.pack(">I", len(data)) + payload + struct.pack(">I", zlib.crc32(payload) & 0xFFFFFFFF)

    raw = b"".join(b"\x00" + row for row in rows)
    ihdr = struct.pack(">IIBBBBB", width, height, 8, 6, 0, 0, 0)
    png = b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) + chunk(b"IDAT", zlib.compress(raw, 9)) + chunk(b"IEND", b"")
    path.write_bytes(png)


def main() -> int:
    out = Path(sys.argv[1] if len(sys.argv) > 1 else "src-tauri/icons/source.png")
    out.parent.mkdir(parents=True, exist_ok=True)
    rows: list[bytes] = []
    for y in range(SIZE):
        row = bytearray()
        for x in range(SIZE):
            row.extend(sample(x + 0.5, y + 0.5))
        rows.append(bytes(row))
    write_png(out, SIZE, SIZE, rows)
    print(f"wrote {out} ({out.stat().st_size} bytes)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
