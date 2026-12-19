"""Generate the Meerkat app icons from the transparent source image.

`src-tauri/icons/icon-source.png` is the top-left mark cut out of the logo board at its native
420x349 size. The cream board was matted out and the antialiased edge colours were cleaned,
so the file can sit on a light or dark taskbar without a cream rim. It is not upscaled: the
512px window icon places it in the middle of a transparent square, and every smaller output
only shrinks it.

    icon.png        512px  the window icon, and what a notification shows
    icon-share.png  256px  a smaller copy of the mark
    icon.ico        multi  the shell picks the size it needs from here
    tray.png         64px  a small copy; the live tray readout is drawn by tray_render

Only Pillow is needed.

    python scripts/make_icons.py
"""
from PIL import Image
import os

OUT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "src-tauri", "icons"))
SOURCE = os.path.join(OUT, "icon-source.png")
PAD = 0.06


def draw(source, size):
    """Fit the source into a square, never larger than its native pixels."""
    inner = int(round(size * (1 - 2 * PAD)))
    scale = min(1.0, inner / source.width)
    width = max(1, int(round(source.width * scale)))
    height = max(1, int(round(source.height * scale)))

    # Resize premultiplied colour and alpha together. Resizing straight RGBA makes Pillow
    # average transparent pixels' black RGB into the edge, which shows up as a dark rim.
    # At 512px the source already fits, so copy it untouched instead of round-tripping its
    # pixels through a resize that would be a no-op geometrically but not numerically.
    if scale == 1.0:
        mark = source.copy()
    else:
        mark = source.convert("RGBa").resize((width, height), Image.LANCZOS).convert("RGBA")
        # The transparent pixels outside the mark carry no colour of their own, and the
        # resize leaves them black. That black is what the shell sees as a dark edge, so
        # fill the whole square with the mark's own orange first and let the alpha do the
        # shaping: a transparent pixel then holds orange, and a half-covered one holds
        # orange at half strength, which is what an antialiased edge of this mark is.
        canvas = Image.new("RGBA", (size, size), (248, 165, 60, 0))
        canvas.alpha_composite(mark, ((size - width) // 2, (size - height) // 2))
        return canvas
    icon = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    icon.alpha_composite(mark, ((size - width) // 2, (size - height) // 2))
    return icon


def main():
    source = Image.open(SOURCE).convert("RGBA")
    draw(source, 512).save(os.path.join(OUT, "icon.png"))
    draw(source, 256).save(os.path.join(OUT, "icon-share.png"))
    draw(source, 64).save(os.path.join(OUT, "tray.png"))

    # The shell picks the nearest entry. These are the sizes a shortcut, a title bar and a
    # file list actually ask for, and each one is downscaled from the source directly.
    ico_sizes = [(16, 16), (20, 20), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)]
    frames = [draw(source, edge) for edge, _ in ico_sizes]
    frames[-1].save(
        os.path.join(OUT, "icon.ico"),
        format="ICO",
        sizes=ico_sizes,
        append_images=frames[:-1],
    )
    print("icons written to", OUT, sorted(os.listdir(OUT)))


if __name__ == "__main__":
    main()
