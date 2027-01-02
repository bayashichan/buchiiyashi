#!/usr/bin/env python3
"""公開ページの書体（丸ゴシック Zen Maru Gothic）を、ページに出る文字だけに絞って作り直す。

  pip install fonttools brotli
  python3 tools/subset-fonts.py

日本語の書体は1つ数MBある。そのまま読み込むとページが重くなるので、下の PAGES に
出てくる文字だけを取り出して assets/fonts/ に置く（1つ100KB前後になる）。

作り直すとき
  - ページの文章を大きく変えたとき（新しい漢字が増えたとき）
  - 管理画面で会場名などを変えたとき（設定の開催回・日時・会場の文字も入れている）
  - PAGES にページを足したとき
入っていない字は、見る人の端末の書体で出る（そこだけ形が変わるが、読める）。
ひらがな・カタカナ・英数字・記号は全部入れてあるので、少しの直しでは欠けない。

書体は SIL Open Font License 1.1（assets/fonts/README.md）。
"""
import json
import re
import sys
import tempfile
import urllib.request
from pathlib import Path

from fontTools import subset

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "assets" / "fonts"

# この書体を使うページ。スクリプトの中の文面（ボタンや案内の言葉）も数える。
# 出展者紹介の、出展者が書いた文章は端末の書体で出すので、ここには入れない。
PAGES = ["new/index.html", "lp/index.html", "exhibitors/index.html", "exhibitors/script.js"]

# 管理画面の設定のうち、ページに出る項目。
CONFIG = "apply/config.json"
CONFIG_KEYS = ["eventName", "eventDate", "eventLocation"]

FAMILY = "Zen+Maru+Gothic"
WEIGHTS = [500, 900]

# 文章を少し直しても欠けないように、いつも入れておく字。
ALWAYS = (
    "".join(chr(c) for c in range(0x20, 0x7F))          # 英数字・記号
    + "".join(chr(c) for c in range(0x3041, 0x3097))    # ひらがな
    + "".join(chr(c) for c in range(0x30A1, 0x30FD))    # カタカナ
    + "、。，．・：；？！゛゜ー—―‐／＼～〜‖｜…‥‘’“”（）〔〕［］｛｝〈〉《》「」『』【】＋－±×÷＝≠＜＞"
    + "￥＄％＃＆＊＠§☆★○●◎◇◆□■△▲▽▼※〒→←↑↓›‹®©™♪　"
    + "０１２３４５６７８９"
    + "年月日時分秒第回階館会場駅徒歩約分無料入出自由開催日曜火水木金土祝休午前後東京都区市町村県"
    + "満枠受付中募集終了次回予定変更延期中止"
)


def page_text(path: Path) -> str:
    """HTMLから、コメントを除いた文字を取り出す（スクリプトの中の文面は残す）。"""
    s = path.read_text(encoding="utf-8")
    s = re.sub(r"<!--.*?-->", "", s, flags=re.S)
    s = re.sub(r"/\*.*?\*/", "", s, flags=re.S)
    s = re.sub(r"^\s*//.*$", "", s, flags=re.M)
    return s


def collect() -> str:
    chars = set(ALWAYS)
    for page in PAGES:
        chars |= set(page_text(ROOT / page))
    cfg = json.loads((ROOT / CONFIG).read_text(encoding="utf-8"))
    for key in CONFIG_KEYS:
        chars |= set(str(cfg.get(key, "")))
    return "".join(sorted(c for c in chars if c >= " "))


def fetch_ttf(weight: int, folder: Path) -> Path:
    """Google Fonts から、絞り込む前の書体（ttf）を取ってくる。"""
    css_url = f"https://fonts.googleapis.com/css2?family={FAMILY}:wght@{weight}&display=swap"
    req = urllib.request.Request(css_url, headers={"User-Agent": "Mozilla/4.0"})
    css = urllib.request.urlopen(req, timeout=60).read().decode("utf-8")
    m = re.search(r"url\((https://fonts\.gstatic\.com/[^)]+\.ttf)\)", css)
    if not m:
        sys.exit(f"書体のURLが見つかりません（{weight}）")
    dest = folder / f"src-{weight}.ttf"
    dest.write_bytes(urllib.request.urlopen(m.group(1), timeout=120).read())
    return dest


def main() -> None:
    # 手元に元の書体があるときは、その置き場所を渡すと取りに行かない。
    #   python3 tools/subset-fonts.py /path/to/folder   （ZenMaruGothic-500.ttf などを置く）
    local = Path(sys.argv[1]) if len(sys.argv) > 1 else None
    text = collect()
    OUT.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory() as tmp:
        for weight in WEIGHTS:
            src = local / f"ZenMaruGothic-{weight}.ttf" if local else fetch_ttf(weight, Path(tmp))
            out = OUT / f"ZenMaruGothic-{weight}.woff2"
            options = subset.Options()
            options.flavor = "woff2"
            options.layout_features = ["*"]
            options.hinting = False
            options.name_IDs = ["*"]          # 著作権とライセンスの表記を書体の中に残す
            options.notdef_outline = True
            font = subset.load_font(str(src), options)
            subsetter = subset.Subsetter(options)
            subsetter.populate(text=text)
            subsetter.subset(font)
            subset.save_font(font, str(out), options)
            print(f"{out.relative_to(ROOT)}  {out.stat().st_size // 1024}KB")
    print(f"{len(text)}文字")


if __name__ == "__main__":
    main()
