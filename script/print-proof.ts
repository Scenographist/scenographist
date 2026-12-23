import { readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "playwright";
import { PDFDocument, PDFName, PDFRawStream, decodePDFRawStream } from "pdf-lib";
import { z } from "zod";
import { canonicalJson, sha256Hex } from "../shared/export/take-publication";
import { verifyReprint } from "../shared/export/print-proof";

async function read(path: string, limit: number) {
  const info = await stat(path);
  if (!info.isFile() || info.size > limit) throw new Error("Invalid or oversized print input");
  const bytes = await readFile(path);
  if (bytes.length > limit) throw new Error("Oversized print input");
  return bytes;
}

/** Preserve logical copy/search text while keeping Chromium's shaped glyph placement. */
function embedActualLabels(pdf: PDFDocument, labels: { lang: string; text: string }[]) {
  const node = pdf.getPage(0).node;
  const stored = pdf.context.lookup(node.get(PDFName.of("Contents")));
  if (!(stored instanceof PDFRawStream)) throw new Error("Unexpected Chromium page content layout");
  const text = Buffer.from(decodePDFRawStream(stored).decode()).toString("latin1");
  const sequences = Array.from(text.matchAll(/^\/NonStruct\s+<<\s*\/MCID\s+\d+\s*>>\s*BDC\s*$/gm));
  // This fixed template writes two header blocks before its single-line labels.
  if (sequences.length !== labels.length + 2) throw new Error("Cannot bind PDF marked content to the ordered labels");
  let output = text;
  for (let i = labels.length - 1; i >= 0; i--) {
    const label = labels[i];
    if (label.lang !== "ar") continue;
    if (!Array.from(label.text).every(c => /[\p{L}\p{M}]/u.test(c) && /\p{Script_Extensions=Arabic}/u.test(c) || c === " ")) {
      throw new Error("Arabic print labels require a single right-to-left script run");
    }
    const start = sequences[i + 2].index;
    const end = sequences[i + 3]?.index ?? text.length;
    const group = output.slice(start, end);
    const clusters = Array.from(new Intl.Segmenter("ar", { granularity: "grapheme" }).segment(label.text), c => c.segment);
    const actual = Buffer.from(clusters.reverse().join(""), "utf16le").swap16().toString("hex").toUpperCase();
    let patched = false;
    const rewritten = group.replace(/BT\n\/ReversedChars BMC\n([\s\S]*?)\nEMC\nET\nEMC/, (_, body: string) => {
      const glyphs = body.replace(/^\/Span[^\n]*\/ActualText[^\n]*BDC\n([\s\S]*?)^EMC$/gm, "$1");
      if (/\b(?:BDC|BMC|EMC)\b/.test(glyphs) || !/^.* Tm$/m.test(glyphs)) throw new Error("Unsupported Chromium Arabic text layout");
      patched = true;
      // Chromium's RTL glyph run is in visual order. Pair it with the same
      // cluster order, so the receiving engine applies its normal bidi copy.
      return "BT\n" + glyphs.replace(/^(.* Tm)$/m, `$1\n/Span <</ActualText <FEFF${actual}>>> BDC`) + "\nEMC\nET\nEMC";
    });
    if (!patched) throw new Error("Chromium did not provide the expected RTL text run");
    output = output.slice(0, start) + rewritten + output.slice(end);
  }
  node.set(PDFName.of("Contents"), pdf.context.register(pdf.context.flateStream(Buffer.from(output, "latin1"))));
}

const [action, first, second, third, fourth] = process.argv.slice(2);
if (!first || !second || !third || !["render", "reprint"].includes(action ?? "")) {
  throw new Error("Usage: node --import tsx script/print-proof.ts render ISSUE.json TRUSTED_SHA256 FONT_DIRECTORY OUTPUT.pdf | reprint RELEASE.pdf TRUSTED_SHA256 OUTPUT.pdf");
}
if (action === "reprint") {
  await writeFile(third, await verifyReprint(await read(first, 64 * 1024 * 1024), second), { flag: "wx" });
} else {
  if (!fourth) throw new Error("Print output is required");
  const plan = JSON.parse((await read(first, 2 * 1024 * 1024)).toString("utf8"));
  const { digest, ...raw } = plan;
  const number = z.number().finite();
  const id = z.string().min(1).max(200);
  const hex = z.string().regex(/^[a-f\d]{64}$/);
  const language = z.enum(["en", "tr", "ar", "ja"]);
  const profile = z.object({
    format: z.literal("scenographist.print-proof/1"), takeId: id, takeDigest: hex, revision: number, issue: number,
    sceneId: id, scale: number.positive(), units: z.literal("millimetres_on_paper"),
    cut: z.object({ from: z.object({ x: number, z: number }), to: z.object({ x: number, z: number }) }),
    paper: z.object({ width_mm: number.min(80).max(3000), height_mm: number.min(80).max(3000), bleed_mm: number.min(0).max(25), finish: id }),
    fonts: z.array(z.object({ id: z.enum(["latin", "arabic", "japanese"]), sha256: hex })).min(1).max(3),
    labels: z.array(z.object({ lang: language, text: id })).min(1).max(12),
    section: z.array(z.object({ id, name: id, s0: number, s1: number, y0: number, y1: number })).min(1).max(500),
  }).strict().parse(raw);
  const computed = await sha256Hex(canonicalJson(profile));
  if (!hex.safeParse(second).success || computed !== second || digest !== second) throw new Error("Print proof digest mismatch");

  const safe = (value: string) => value.replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
  const fontCss = [];
  for (const f of profile.fonts) {
    const bytes = await read(join(third, f.id + ".ttf"), 16 * 1024 * 1024);
    if (await sha256Hex(bytes) !== f.sha256) throw new Error(`Print font digest mismatch: ${f.id}`);
    fontCss.push(`@font-face{font-family:${f.id};src:url(data:font/ttf;base64,${bytes.toString("base64")}) format("truetype");font-display:block}`);
  }
  const { width_mm: trimW, height_mm: trimH, bleed_mm: bleed } = profile.paper;
  const width = trimW + 2 * bleed, height = trimH + 2 * bleed;
  if (width > 3000 || height > 3000) throw new Error("Print media exceeds the proof profile");
  const paper = 1000 / profile.scale;
  const low = Math.min(...profile.section.map(p => p.y0)), high = Math.max(...profile.section.map(p => p.y1));
  const depth = Math.max(...profile.section.map(p => p.s1)) * paper, elevation = (high - low) * paper;
  if (depth + 20 > trimW || elevation + 155 > trimH || elevation <= 0) throw new Error("Section does not fit at the selected print scale");
  const markup = profile.labels.map(({ lang, text }) => `<div class="label"><span lang="${lang}" dir="${lang === "ar" ? "rtl" : "ltr"}">${safe(text)}</span></div>`).join("");
  const rectangles = profile.section.map(s =>
    `<rect x="${s.s0 * paper}" y="${(high - s.y1) * paper}" width="${(s.s1 - s.s0) * paper}" height="${(s.y1 - s.y0) * paper}"/>`).join("");
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.route(/https?:/, route => route.abort());
    await page.setContent(`<!doctype html><meta charset="utf-8"><style>
      ${fontCss.join("")}
      @page{size:${width}mm ${height}mm;margin:0}
      *{box-sizing:border-box}body{margin:0;color:#161616;font:5mm latin,sans-serif}
      main{margin:${bleed}mm;width:${trimW}mm;height:${trimH}mm;padding:10mm}
      h1{font-size:8mm;margin:0 0 4mm}p{margin:0 0 5mm}
      .label{white-space:nowrap;width:100%;margin-bottom:1mm}
      [lang=ar]{font-family:arabic}[lang=ja]{font-family:japanese}
      svg{margin-top:4mm}
      </style><main><h1>Section proof</h1><p>${safe(profile.takeId)} · Issue ${profile.issue} · Scale 1:${profile.scale} · ${safe(profile.paper.finish)}</p>
      ${markup}<svg xmlns="http://www.w3.org/2000/svg" width="${depth}mm" height="${elevation}mm" viewBox="0 0 ${depth} ${elevation}">
      <g fill="none" stroke="#161616" stroke-width=".25">${rectangles}</g></svg></main>`);
    await page.evaluate(() => document.fonts.ready);
    const layout = await page.locator(".label").evaluateAll(labels => labels.map(label => {
      const a = label.getBoundingClientRect(), b = label.firstElementChild!.getBoundingClientRect();
      const main = label.closest("main")!.getBoundingClientRect();
      return { fits: b.left >= a.left && b.right <= a.right && b.top >= main.top && b.bottom <= main.bottom, width: b.width, height: b.height };
    }));
    if (layout.some(l => !l.fits || l.width <= 0 || l.height <= 0)) throw new Error("A drawing label is clipped or has no visible extent");
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("DOM.enable"); await cdp.send("CSS.enable");
    const { root } = await cdp.send("DOM.getDocument");
    const { nodeIds } = await cdp.send("DOM.querySelectorAll", { nodeId: root.nodeId, selector: ".label span" });
    const fonts = await Promise.all(nodeIds.map(nodeId => cdp.send("CSS.getPlatformFontsForNode", { nodeId })));
    if (fonts.some(row => row.fonts.length !== 1 || !row.fonts[0].isCustomFont || !row.fonts[0].glyphCount))
      throw new Error("An unpinned fallback font or missing glyph was used");
    const bytes = await page.pdf({ preferCSSPageSize: true, displayHeaderFooter: false, tagged: true });
    const pdf = await PDFDocument.load(bytes, { updateMetadata: false });
    if (pdf.getPageCount() !== 1) throw new Error("Drawing did not fit one sheet");
    const point = 72 / 25.4, sheet = pdf.getPage(0);
    if (Math.abs(sheet.getWidth() - width * point) > 1 || Math.abs(sheet.getHeight() - height * point) > 1)
      throw new Error("Browser print dimensions differ from the planned sheet");
    sheet.setMediaBox(0, 0, width * point, height * point);
    sheet.setCropBox(0, 0, width * point, height * point);
    sheet.setBleedBox(0, 0, width * point, height * point);
    sheet.setTrimBox(bleed * point, bleed * point, trimW * point, trimH * point);
    embedActualLabels(pdf, profile.labels);
    const released = await pdf.save();
    await writeFile(fourth, released, { flag: "wx" });
    console.log(JSON.stringify({ issue: profile.issue, revision: profile.revision, cut: profile.cut, planDigest: computed,
      pdfDigest: await sha256Hex(released), print_mm: [width, height], trim_mm: [trimW, trimH], browser: browser.version(), layout, fonts }, null, 2));
  } finally {
    await browser.close();
  }
}
