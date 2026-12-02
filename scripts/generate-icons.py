"""Render the approved Roundhouse SVG artwork. Requires Pillow and ImageMagick 7."""

from io import BytesIO
from math import ceil
from pathlib import Path
import struct
import subprocess

from PIL import Image


ROOT = Path(__file__).resolve().parent.parent
ARTWORK = ROOT / "standalone" / "renderer" / "src" / "assets"
DEST = ROOT / "resources" / "icons"
TILE_PNG_SIZES = (16, 20, 24, 32, 40, 48, 64, 128, 256)
APP_ICON_SIZES = (16, 20, 24, 30, 32, 36, 40, 48, 60, 64, 72, 80, 96, 128, 256)
TRAY_SIZES = (16, 20, 24, 32, 40, 48, 64)
TRAY_MARK_FILL = 0.85


def render_svg(name):
    # Render above the largest requested size so each frame gets a fresh reduction.
    try:
        png = subprocess.check_output(
            ["magick", "-background", "none", "-density", "192", str(ARTWORK / name), "png32:-"]
        )
    except FileNotFoundError as error:
        raise SystemExit("Install ImageMagick 7 to regenerate Roundhouse icons.") from error
    with Image.open(BytesIO(png)) as image:
        return image.convert("RGBA")


def png_bytes(image):
    with BytesIO() as data:
        image.save(data, format="PNG")
        return data.getvalue()


def write_ico(path, frames):
    # Embed the rendered PNG frames directly so the encoder cannot rescale them.
    offset = 6 + 16 * len(frames)
    directory = bytearray(struct.pack("<HHH", 0, 1, len(frames)))
    for size, data in frames.items():
        directory.extend(struct.pack("<BBBBHHII", size % 256, size % 256, 0, 0, 1, 32, len(data), offset))
        offset += len(data)
    path.write_bytes(directory + b"".join(frames.values()))


def tray_mask(image):
    mask = image.getchannel("A")
    left, top, right, bottom = mask.getbbox()
    size = ceil(max(right - left, bottom - top) / TRAY_MARK_FILL)
    x = (left + right - size) // 2
    y = (top + bottom - size) // 2
    return mask.crop((x, y, x + size, y + size))


def tray_frames(mask, color):
    frames = {}
    for size in TRAY_SIZES:
        image = Image.new("RGBA", (size, size), color)
        image.putalpha(mask.resize((size, size), Image.Resampling.LANCZOS))
        frames[size] = png_bytes(image)
    return frames


def main():
    (DEST / "win").mkdir(parents=True, exist_ok=True)
    tile = render_svg("roundhouse-icon-dark.svg")
    frames = {size: png_bytes(tile.resize((size, size), Image.Resampling.LANCZOS)) for size in APP_ICON_SIZES}

    (DEST / "Roundhouse.png").write_bytes(frames[256])
    for size in TILE_PNG_SIZES:
        (DEST / f"Roundhouse-{size}.png").write_bytes(frames[size])
    write_ico(DEST / "win" / "Roundhouse.ico", frames)

    # A larger unplated mark leaves the bay gaps visible on small tray surfaces.
    mask = tray_mask(render_svg("roundhouse-mark.svg"))
    for variant, color in [("Light", "white"), ("Dark", "black")]:
        write_ico(DEST / "win" / f"Roundhouse-Tray-{variant}.ico", tray_frames(mask, color))
    print("Generated Roundhouse tile PNGs, multi-size Windows ICO, and light and dark tray ICOs.")


if __name__ == "__main__":
    main()
