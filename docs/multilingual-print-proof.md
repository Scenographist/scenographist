# Multilingual drawing proof

The local proof freezes a take and directed section line, visible slice geometry, font digests, scale, language-labelled text, paper finish, trim and bleed. Later camera changes do not move a frozen section. A changed cut becomes a new issue. The reprint command verifies the released PDF digest before copying its exact bytes.

The renderer uses pinned local font bytes and Chromium's native shaping. It checks each label's DOM bounds and visits the actual rendered font through Chromium's font inspection API. The current Arabic print profile accepts single-script right-to-left labels. A fixed tagged-PDF template attaches logical text to the shaped Arabic glyphs. MuPDF 1.26.7 finds and copies all four fixture strings and verifies visible ink in the search regions. Native Apple PDFKit finds the Turkish and Japanese control strings; its Arabic search on this proof did not return the complete string.

```sh
node --import tsx scripts/receiving/print-proof-fixture.ts /tmp/proof.json
node --import tsx script/print-proof.ts render /tmp/proof.json TRUSTED_PLAN_SHA256 /tmp/proof-fonts /tmp/sheet.pdf
node --import tsx script/print-proof.ts reprint /tmp/sheet.pdf RELEASE_PDF_SHA256 /tmp/reprint.pdf
python -I scripts/receiving/check_print_proof.py /tmp/sheet.pdf /tmp/reprint.pdf
```

Use the checked in `client/public/fonts/jetbrains-mono/variable.ttf` as `latin.ttf`. Use the [OFL Noto Sans Arabic font](https://github.com/google/fonts/blob/main/ofl/notosansarabic/NotoSansArabic%5Bwdth%2Cwght%5D.ttf) with Git blob ID `f1d01edce4ebaedcbe9a06fc75fec07b304ec3df` as `arabic.ttf`. Use the [pinned OFL Noto Sans JP font](https://github.com/google/fonts/blob/66a36c8c94b1a5d992ee4e7f392fccfe4945767c/ofl/notosansjp/NotoSansJP%5Bwght%5D.ttf) as `japanese.ttf`. The fixture embeds their SHA-256 digests and refuses substitution. SVG section vectors and Latin/Arabic/Japanese text remain live PDF content. PDF bounding boxes confirm the 2,000 × 1,000 mm trim and 5 mm bleed on every edge. This is an offline digital proof. Shared app issuance, arbitrary mixed-direction text and physical printer verification remain open. [Exact proof receipt](receiving/2026-12-21-print-proof.json)
