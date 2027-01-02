# 同梱している書体

公開ページ（`assets/festa.css`）で使う丸ゴシック。

- **Zen Maru Gothic**（中太 500・極太 900）
  Copyright 2021 The Zen Maru Gothic Authors (https://github.com/googlefonts/zen-marugothic)
  SIL Open Font License 1.1 で配布されている書体（全文は `OFL.txt`）。

ここにあるのは、ページに出る文字だけに絞ったもの。文章を大きく変えたときは作り直す。

```bash
pip install fonttools brotli
python3 tools/subset-fonts.py
```

入っていない字は、見る人の端末の書体で出る（そこだけ形が変わるが、読める）。
