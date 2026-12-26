"""Создаёт значки Android из исходного логотипа VOY.png (Pillow)."""
from pathlib import Path

from PIL import Image


ROOT = Path(__file__).resolve().parents[1]
SOURCE = ROOT.parent / "VOY.png"
ICON_BG = (59, 85, 138)


def main():
    image = Image.open(SOURCE).convert("RGBA")

    legacy_sizes = {
        "mdpi": 48,
        "hdpi": 72,
        "xhdpi": 96,
        "xxhdpi": 144,
        "xxxhdpi": 192,
    }
    for density, size in legacy_sizes.items():
        folder = ROOT / "res" / f"mipmap-{density}"
        folder.mkdir(parents=True, exist_ok=True)
        icon = image.resize((size, size), Image.Resampling.LANCZOS)
        icon.save(folder / "ic_launcher.png", optimize=True)

    # Для адаптивных значков убираем надпись «by Omic» у края и помещаем
    # основные буквы в безопасную центральную область.
    crop = image.crop((150, 300, 1850, 2000))
    foreground_sizes = {
        "mdpi": 108,
        "hdpi": 162,
        "xhdpi": 216,
        "xxhdpi": 324,
        "xxxhdpi": 432,
    }
    for density, size in foreground_sizes.items():
        folder = ROOT / "res" / f"mipmap-{density}"
        folder.mkdir(parents=True, exist_ok=True)
        canvas = Image.new("RGBA", (size, size), ICON_BG + (255,))
        target = round(size * 60 / 108)
        logo = crop.resize((target, target), Image.Resampling.LANCZOS)
        offset = (size - target) // 2
        canvas.alpha_composite(logo, (offset, offset))
        canvas.save(folder / "ic_launcher_foreground.png", optimize=True)

    anydpi = ROOT / "res" / "mipmap-anydpi-v26"
    anydpi.mkdir(parents=True, exist_ok=True)
    adaptive = """<?xml version="1.0" encoding="utf-8"?>
<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">
    <background android:drawable="@color/voy_icon_background" />
    <foreground android:drawable="@mipmap/ic_launcher_foreground" />
</adaptive-icon>
"""
    (anydpi / "ic_launcher.xml").write_text(adaptive, encoding="utf-8")


if __name__ == "__main__":
    main()
