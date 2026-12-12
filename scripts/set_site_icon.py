#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""サイトのタブ用アイコン（favicon）を、登録済みの絵柄から切り替える。

使い方:
  python scripts/set_site_icon.py                 # いま選ばれている絵柄を再生成
  python scripts/set_site_icon.py list            # 使える絵柄の一覧
  python scripts/set_site_icon.py db-puzzle-deep  # 指定の絵柄に切り替えて favicon を書き直す
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

try:
    from PIL import Image
except ImportError as import_error:
    raise SystemExit(
        "Pillow が必要です。例: pip install Pillow"
    ) from import_error

ROOT = Path(__file__).resolve().parents[1]
ICONS_DIR = ROOT / "public" / "icons"
ACTIVE_JSON = ICONS_DIR / "active.json"
FAVICON_PATH = ROOT / "public" / "favicon.png"
APPLE_TOUCH_PATH = ROOT / "public" / "apple-touch-icon.png"

# ブラウザのタブ用（小さい）と、スマホのホーム画面用（大きめ）
FAVICON_SIZE = 32
APPLE_TOUCH_SIZE = 180


def load_catalog() -> dict:
    """active.json を読み、絵柄の一覧といまの選択を返す。"""
    catalog = json.loads(ACTIVE_JSON.read_text(encoding="utf-8"))
    if "active" not in catalog or "variants" not in catalog:
        raise SystemExit(f"形式が不正です: {ACTIVE_JSON}")
    return catalog


def list_variants(catalog: dict) -> None:
    """使える絵柄の名前と説明を標準出力へ出す。"""
    active_name = catalog["active"]
    print(f"active: {active_name}")
    print()
    for variant_name, meta in catalog["variants"].items():
        mark = "*" if variant_name == active_name else " "
        label = meta.get("label", "")
        note = meta.get("note", "")
        print(f"[{mark}] {variant_name}  — {label}")
        if note:
            print(f"      {note}")


def resolve_source_path(catalog: dict, variant_name: str) -> Path:
    """絵柄名から、icons フォルダ内の元画像パスを決める。"""
    variants = catalog["variants"]
    if variant_name not in variants:
        known = ", ".join(variants.keys())
        raise SystemExit(f"不明な絵柄: {variant_name}\n使える名前: {known}")

    file_name = variants[variant_name]["file"]
    source_path = ICONS_DIR / file_name
    if not source_path.is_file():
        raise SystemExit(f"画像ファイルがありません: {source_path}")
    return source_path


def write_resized_png(source_path: Path, output_path: Path, side_length: int) -> None:
    """元画像を正方形に縮小して PNG で保存する。"""
    source_image = Image.open(source_path).convert("RGBA")
    resized_image = source_image.resize(
        (side_length, side_length), Image.Resampling.LANCZOS
    )
    resized_image.save(output_path, "PNG", optimize=True)


def apply_variant(variant_name: str) -> None:
    """指定の絵柄を active にし、favicon / apple-touch-icon を書き直す。"""
    catalog = load_catalog()
    source_path = resolve_source_path(catalog, variant_name)

    write_resized_png(source_path, FAVICON_PATH, FAVICON_SIZE)
    write_resized_png(source_path, APPLE_TOUCH_PATH, APPLE_TOUCH_SIZE)

    catalog["active"] = variant_name
    ACTIVE_JSON.write_text(
        json.dumps(catalog, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )

    label = catalog["variants"][variant_name].get("label", variant_name)
    print(f"切り替えました: {variant_name}（{label}）")
    print(f"  → {FAVICON_PATH.relative_to(ROOT)} ({FAVICON_SIZE}x{FAVICON_SIZE})")
    print(f"  → {APPLE_TOUCH_PATH.relative_to(ROOT)} ({APPLE_TOUCH_SIZE}x{APPLE_TOUCH_SIZE})")
    print(f"  → {ACTIVE_JSON.relative_to(ROOT)}")


def main(argv: list[str]) -> None:
    catalog = load_catalog()

    # 引数なし → いまの active を再生成（ファイルだけ直したいとき）
    if len(argv) == 0:
        apply_variant(catalog["active"])
        return

    command_or_name = argv[0]
    if command_or_name in {"list", "-l", "--list"}:
        list_variants(catalog)
        return

    if command_or_name in {"-h", "--help", "help"}:
        print(__doc__)
        return

    apply_variant(command_or_name)


if __name__ == "__main__":
    main(sys.argv[1:])
