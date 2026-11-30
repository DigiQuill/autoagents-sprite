# Axis CJK Sans

The server embeds a subset of this font when PDF text contains Han, kana, or Hangul. The font combines Noto Sans CJK SC and the uncovered glyphs from Noto Sans, so single text runs can contain East Asian and European scripts. Han glyphs use the Simplified Chinese source font's default forms.

The [SIL Open Font License](OFL.txt) applies to the combined font. To rebuild it, install FontTools 4.60.2 in an isolated Python environment and download these source files.

| Source | SHA-256 |
| --- | --- |
| [Noto Sans CJK SC variable TTF, v2.004](https://github.com/notofonts/noto-cjk/blob/Sans2.004/Sans/Variable/TTF/NotoSansCJKsc-VF.ttf) | `990c807e79c25662a5a9ecf7f971baeb2bf2eab9a559e5ecf15cdfdb8561d21f` |
| [Noto Sans variable TTF, Google Fonts](https://github.com/google/fonts/blob/2984c575fdce412ee02b2baaba67672b9a9434d8/ofl/notosans/NotoSans%5Bwdth%2Cwght%5D.ttf) | `bfb7bb691513f12e734dc346c03a03f784912432d7e3fa8e56efcf906fe86b3d` |

```sh
python src/fonts/build-font.py NotoSansCJKsc-VF.ttf 'NotoSans[wdth,wght].ttf' src/fonts/AxisCJKSans-Regular.ttf
```
