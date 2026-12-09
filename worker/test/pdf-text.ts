/** Visible text of every content stream in a pdf-lib PDF (WinAnsi hex strings), for readback tests. */
import { PDFDocument, PDFRawStream, decodePDFRawStream } from "pdf-lib";

export async function pdfText(bytes: Uint8Array) {
  const doc = await PDFDocument.load(bytes);
  let text = "";
  for (const [, obj] of doc.context.enumerateIndirectObjects()) {
    if (!(obj instanceof PDFRawStream)) continue;
    const raw = new TextDecoder("latin1").decode(decodePDFRawStream(obj).decode());
    for (const m of raw.matchAll(/<([0-9A-Fa-f]+)>\s*Tj/g))
      text += m[1].replace(/../g, (h) => String.fromCharCode(parseInt(h, 16))) + "\n";
  }
  return { doc, text };
}
