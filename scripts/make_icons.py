"""Generate the Meerkat app icons from the vector mark.

`src-tauri/icons/meerkat.svg` is the single source of truth: an orange sun disc cut flat on
the horizon, the white head and chest of a meerkat in front of it, and its dark back,
shoulder and muzzle behind. It is the mark from the logo exploration board, traced and
cleaned up as paths, and it is the file to open to change the identity.

Everything else in this folder is derived from it here, never edited by hand:

    icon.png        512px  the window icon, and what a notification shows
    icon-share.png  256px  a smaller copy of the mark
    icon.ico        multi  the shell picks the size it needs from here
    tray.png         64px  a small copy; the live tray readout is drawn by tray_render

Each output is rendered from the paths at its own size and then averaged down. Rendering
per size instead of resizing one big bitmap is why a 16px taskbar icon keeps a clean edge:
the 4x supersample does the antialiasing, and the detail a 16px cell cannot hold is lost at
that size rather than smeared in from a larger one.

Only Pillow is needed. The SVG is parsed here because a headless rasteriser is not a
dependency this repo wants, and the subset understood is deliberately small: M, L, C, H, V
and Z, absolute or relative. Keep the mark inside that subset -- anything else (A, S, Q,
transforms) fails loudly instead of being guessed at.

    python scripts/make_icons.py
"""
from PIL import Image, ImageChops, ImageDraw
import os
import re

OUT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "src-tauri", "icons"))
SVG = os.path.join(OUT, "meerkat.svg")

# Supersampling factor: how many device pixels per output pixel are drawn before the
# average. 4 is where a 16px icon stops showing steps without costing anything here.
SUPERSAMPLE = 4

# Numbers a command takes, so the data can be walked without a case per command.
ARITY = {"M": 2, "L": 2, "C": 6, "H": 1, "V": 1, "Z": 0}
TOKEN = re.compile(r"[MmZzLlHhVvCc]|[-+]?(?:\d*\.\d+|\d+\.?)(?:[eE][-+]?\d+)?")


# ---------------------------------------------------------------------------
# the svg subset
# ---------------------------------------------------------------------------


def parse_path(d):
    """One `d` attribute as subpaths of absolute points, curves already flattened."""
    tokens = TOKEN.findall(d)
    subpaths = []
    current = None
    start = pos = (0.0, 0.0)
    command = None
    i = 0

    def offset(values):
        """Shift a relative command's x,y pairs by the current point."""
        return [(x + pos[0], y + pos[1]) for x, y in zip(values[::2], values[1::2])]

    while i < len(tokens):
        token = tokens[i]
        if token.isalpha():
            command = token
            i += 1
        if command is None:
            raise ValueError(f"path data opens with a number: {d[:32]}")
        upper = command.upper()
        if upper not in ARITY:
            raise ValueError(f"unsupported path command {command!r} in {d[:32]}")

        i_next = i + ARITY[upper]
        values = [float(v) for v in tokens[i:i_next]]
        if len(values) != ARITY[upper]:
            raise ValueError(f"{command!r} wants {ARITY[upper]} numbers in {d[:32]}")
        i = i_next
        relative = command.islower()

        if upper == "Z":
            if current is not None:
                current.append(start)
                if len(current) > 2:
                    subpaths.append(current)
            current, pos = None, start
            continue

        if upper == "M":
            points = offset(values) if relative else [(values[0], values[1])]
            if current is not None and len(current) > 2:
                subpaths.append(current)
            current = [points[0]]
            start = pos = points[0]
            # SVG reuses M for extra pairs; they are line-to's.
            command = "l" if relative else "L"
        elif upper == "L":
            point = offset(values)[0] if relative else (values[0], values[1])
            current.append(point)
            pos = point
        elif upper == "H":
            x = values[0] + pos[0] if relative else values[0]
            pos = (x, pos[1])
            current.append(pos)
        elif upper == "V":
            y = values[0] + pos[1] if relative else values[0]
            pos = (pos[0], y)
            current.append(pos)
        elif upper == "C":
            pairs = offset(values) if relative else list(zip(values[::2], values[1::2]))
            current.extend(bezier(pos, pairs))
            pos = pairs[2]

    if current is not None and len(current) > 2:
        subpaths.append(current)
    return subpaths


def bezier(p0, control, steps=24):
    """Flatten one cubic: the points after `p0`, the end point included."""
    c1, c2, end = control
    points = []
    for s in range(1, steps + 1):
        t = s / steps
        u = 1 - t
        a, b, c, d = u * u * u, 3 * u * u * t, 3 * u * t * t, t * t * t
        points.append(
            (
                a * p0[0] + b * c1[0] + c * c2[0] + d * end[0],
                a * p0[1] + b * c1[1] + c * c2[1] + d * end[1],
            )
        )
    return points


def read_mark():
    """The mark's shapes as [(colour, [ring, ...]), ...], and the square they are drawn in."""
    text = open(SVG, encoding="utf-8").read()
    box = re.search(r'viewBox="0 0 (\d+(?:\.\d+)?) (\d+(?:\.\d+)?)"', text)
    if box is None:
        raise ValueError(f"{SVG} needs a square viewBox")
    view = float(box.group(1))
    if float(box.group(2)) != view:
        raise ValueError(f"{SVG} must be square to make a square icon")
    shapes = []
    for tag in re.findall(r"<path\b[^>]*>", text):
        fill = re.search(r'\bfill="([^"]+)"', tag)
        data = re.search(r'\bd="([^"]+)"', tag)
        if fill is None or data is None:
            raise ValueError("every path in the mark needs a fill and a d attribute")
        shapes.append((fill.group(1), parse_path(data.group(1))))
    if not shapes:
        raise ValueError(f"no filled paths in {SVG}")

    # A misread path still draws something, just not the mark, and the damage is quiet:
    # everything ends up squashed into a corner of the icon. The viewBox is the whole
    # coordinate space, so anything outside it means the data was not read as written.
    for fill, rings in shapes:
        for ring in rings:
            for x, y in ring:
                if not (-1.0 <= x <= view + 1.0 and -1.0 <= y <= view + 1.0):
                    raise ValueError(
                        f"{fill} leaves the {view:g} viewBox at ({x:.1f}, {y:.1f})"
                    )
    return shapes, view


def colour_of(fill):
    value = fill.lstrip("#")
    if len(value) == 3:
        value = "".join(c * 2 for c in value)
    return (int(value[0:2], 16), int(value[2:4], 16), int(value[4:6], 16))


# ---------------------------------------------------------------------------
# rendering
# ---------------------------------------------------------------------------


def coverage(rings, box, factor, bleed=0):
    """Even-odd coverage of one shape's rings, optionally grown by `bleed` pixels.

    Even-odd is what punches the eye out of the head. `bleed` exists for the downsample:
    without it the pixels just outside a shape stay black, they get averaged with the shape
    at the edge, and every icon in the folder wears a grey rim on a light background.
    """
    mask = Image.new("L", box, 0)
    for ring in rings:
        points = [(x * factor, y * factor) for x, y in ring]
        single = Image.new("L", box, 0)
        if bleed:
            ImageDraw.Draw(single).polygon(points, fill=255, outline=255, width=2 * bleed)
        else:
            ImageDraw.Draw(single).polygon(points, fill=255)
        mask = ImageChops.difference(mask, single)
    return mask


def render(shapes, size, view, supersample=SUPERSAMPLE):
    """Draw the mark at `size` px, `supersample` times larger, then average it down."""
    big = int(size) * supersample
    factor = big / view
    box = (big, big)
    colour = Image.new("RGB", box, (0, 0, 0))
    alpha = Image.new("L", box, 0)

    for fill, rings in shapes:
        colour.paste(
            Image.new("RGB", box, colour_of(fill)),
            (0, 0),
            coverage(rings, box, factor, bleed=supersample),
        )
        alpha = ImageChops.lighter(alpha, coverage(rings, box, factor))

    out = colour.resize((int(size), int(size)), Image.BOX).convert("RGBA")
    out.putalpha(alpha.resize((int(size), int(size)), Image.BOX))
    return out


def main():
    shapes, view = read_mark()
    os.makedirs(OUT, exist_ok=True)

    def draw(size):
        return render(shapes, size, view)

    draw(512).save(os.path.join(OUT, "icon.png"))
    draw(256).save(os.path.join(OUT, "icon-share.png"))
    draw(64).save(os.path.join(OUT, "tray.png"))

    # The shell picks the nearest entry, so the set covers the sizes Windows actually asks
    # for. 16 to 48 is the range a shortcut, a title bar and a file list hit.
    ico_sizes = [(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)]
    frames = [draw(edge) for edge, _ in ico_sizes]
    frames[-1].save(
        os.path.join(OUT, "icon.ico"),
        format="ICO",
        sizes=ico_sizes,
        append_images=frames[:-1],
    )
    print("icons written to", OUT, sorted(os.listdir(OUT)))


if __name__ == "__main__":
    main()