import { PDFDocument, StandardFonts } from "pdf-lib";
import type { Env } from "../env";
import { estimateSchema, type clientEstimate, type EstimateVersion } from "../../shared/project-estimates";
import { notFound } from "../lib/errors";
import { estimateRoot } from "../lib/storage-keys";

export const estimatePrefix = (user: string, project: string) => `${estimateRoot(user)}${project}/`;

/** Beside the versions and not among them, so an earlier release does not list a decision as an estimate. */
export const decisionPrefix = (user: string, project: string) => `${estimateRoot(user)}${project}.decisions/`;

const looksLikeId = /^[a-f0-9]{64}$/;
export async function readEstimate(bucket: Env["BUCKET"], prefix: string, id: string): Promise<EstimateVersion> {
  if (!looksLikeId.test(id)) throw notFound("Estimate not found");
  const item = await bucket.get(prefix + id);
  if (!item) throw notFound("Estimate not found");
  return { id, createdAt: item.uploaded.toISOString(), estimate: estimateSchema.parse(await item.json()) };
}

export async function deleteProjectEstimates(env: Pick<Env, "BUCKET">, user: string, project: string) {
  for (const prefix of [estimatePrefix(user, project), decisionPrefix(user, project)]) {
    let cursor: string | undefined;
    do {
      const objects = await env.BUCKET.list({ prefix, cursor });
      if (objects.objects.length) await env.BUCKET.delete(objects.objects.map(object => object.key));
      cursor = objects.truncated ? objects.cursor : undefined;
    } while (cursor);
  }
}

export async function clientEstimatePdf(estimate: ReturnType<typeof clientEstimate>) {
  const pdf = await PDFDocument.create({ updateMetadata: false });
  pdf.setTitle("Project estimate");
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  let page = pdf.addPage([595, 842]);
  let y = 790;
  const print = (line: string, size = 10, strong = false) => {
    // PDF's standard fonts accept only WinAnsi. The CSV preserves all Unicode.
    const activeFont = strong ? bold : font;
    const rows = [""];
    for (const character of line.replace(/–/g, "-").replace(/[^\x20-\x7e\xa0-\xff]/g, "?")) {
      const index = rows.length - 1;
      if (activeFont.widthOfTextAtSize(rows[index] + character, size) > 507) rows.push(character);
      else rows[index] += character;
    }
    for (const row of rows) {
      if (y < 50) {
        page = pdf.addPage([595, 842]);
        y = 790;
      }
      page.drawText(row, { x: 44, y, size, font: activeFont });
      y -= size + 9;
    }
  };
  print("Project estimate", 24, true);
  print(`As of ${estimate.asOf}   |   ${estimate.currency}`);
  print(estimate.leadAssumption);
  print(`Priced subtotal ${estimate.subtotal}   |   Estimate total ${estimate.total ?? "Unpriced"}`, 11, true);
  y -= 9;
  for (const row of estimate.rows) {
    print(row.item, 10, true);
    print(`${row.quantity} ${row.unit}   |   ${row.amount ?? "Unpriced"}   |   ${row.lead ? `${row.lead.minimum}-${row.lead.maximum} business days (${row.lead.basis})` : "Lead time unknown"}`, 9);
  }
  return pdf.save({ useObjectStreams: false });
}
