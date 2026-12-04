/**
 * Minimal hand-written PDF 1.4 writer: pages, lines, rectangles, dashes and
 * Helvetica text. No library, so nothing new enters package.json.
 *
 * Ownership: the PDF writer choice belongs to lens-film (#15). Until #15 lands
 * this is the single PDF module in the Worker; #15 either adopts it or replaces
 * it, and every PDF caller (build sheet today, plan/shot list later) moves with
 * it. Do not add a second PDF writer.
 *
 * Units are PDF points (1/72 inch); 1 mm = 72 / 25.4 pt. The origin is the
 * bottom-left of the page. Text is WinAnsi; characters outside printable ASCII
 * are replaced, so callers should write "x" rather than "×".
 */
export const MM = 72 / 25.4;
export const A3_LANDSCAPE = { width: 420 * MM, height: 297 * MM };

const num = (v: number) => (Math.round(v * 100) / 100).toString();

function escapeText(s: string) {
  return s
    .replace(/[^\x20-\x7e]/g, "?")
    .replace(/\\/g, "\\\\")
    .replace(/\(/g, "\\(")
    .replace(/\)/g, "\\)");
}

export class PdfPage {
  readonly ops: string[] = [];
  constructor(
    readonly width: number,
    readonly height: number,
  ) {}
  lineWidth(w: number) {
    this.ops.push(`${num(w)} w`);
    return this;
  }
  dash(on: number | null, off = on ?? 0) {
    this.ops.push(on ? `[${num(on)} ${num(off)}] 0 d` : "[] 0 d");
    return this;
  }
  gray(level: number) {
    this.ops.push(`${num(level)} G ${num(level)} g`);
    return this;
  }
  line(x1: number, y1: number, x2: number, y2: number) {
    this.ops.push(`${num(x1)} ${num(y1)} m ${num(x2)} ${num(y2)} l S`);
    return this;
  }
  polyline(points: Array<[number, number]>, close = false) {
    if (points.length < 2) return this;
    const [first, ...rest] = points;
    this.ops.push(
      `${num(first[0])} ${num(first[1])} m ${rest.map(([x, y]) => `${num(x)} ${num(y)} l`).join(" ")} ${close ? "s" : "S"}`,
    );
    return this;
  }
  rect(x: number, y: number, w: number, h: number) {
    this.ops.push(`${num(x)} ${num(y)} ${num(w)} ${num(h)} re S`);
    return this;
  }
  text(x: number, y: number, size: number, value: string, bold = false) {
    this.ops.push(
      `BT /${bold ? "F2" : "F1"} ${num(size)} Tf ${num(x)} ${num(y)} Td (${escapeText(value)}) Tj ET`,
    );
    return this;
  }
}

export class PdfDocument {
  private pages: PdfPage[] = [];
  constructor(private title = "Document") {}
  addPage(width = A3_LANDSCAPE.width, height = A3_LANDSCAPE.height) {
    const page = new PdfPage(width, height);
    this.pages.push(page);
    return page;
  }
  /** Serialise. Output is ASCII only, so string length equals byte length. */
  toBytes(): Uint8Array {
    const objects: string[] = [];
    const add = (body: string) => objects.push(body) - 1 + 1; // 1-based ids
    const catalog = add(""); // patched below
    const pagesId = add("");
    const font1 = add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>");
    const font2 = add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>");
    const info = add(`<< /Title (${escapeText(this.title)}) /Producer (Scenographist) >>`);
    const kids: number[] = [];
    for (const page of this.pages) {
      const stream = page.ops.join("\n");
      const content = add(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
      kids.push(
        add(
          `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 ${num(page.width)} ${num(page.height)}] /Resources << /Font << /F1 ${font1} 0 R /F2 ${font2} 0 R >> >> /Contents ${content} 0 R >>`,
        ),
      );
    }
    objects[catalog - 1] = `<< /Type /Catalog /Pages ${pagesId} 0 R >>`;
    objects[pagesId - 1] = `<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(" ")}] /Count ${kids.length} >>`;
    let out = "%PDF-1.4\n";
    const offsets: number[] = [];
    objects.forEach((body, i) => {
      offsets.push(out.length);
      out += `${i + 1} 0 obj\n${body}\nendobj\n`;
    });
    const xref = out.length;
    out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
    for (const o of offsets) out += `${o.toString().padStart(10, "0")} 00000 n \n`;
    out += `trailer\n<< /Size ${objects.length + 1} /Root ${catalog} 0 R /Info ${info} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
    return new TextEncoder().encode(out);
  }
}
