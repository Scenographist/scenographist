/**
 * Workshop drawing as PDF (#24): front, side and plan views with dimensions in
 * mm at the stated scale, then an isometric view, an exploded view with
 * numbered parts and the cut list. Every page carries a title block stating the
 * scene, piece, date drawn, scale, take name and whether the geometry is exact
 * or visual only. Unchecked dimensions are marked with an asterisk.
 */
import { PdfDocument, MM, type PdfPage } from "../pdf";
import type { ReadySheet } from "./sheet";
import { fidelityLabel, mm as toMm } from "./csv";

const PAGE_H = 297;

function titleBlock(page: PdfPage, sheet: ReadySheet, pageNo: number, pages: number) {
  const x = 300 * MM,
    y = 10 * MM,
    w = 110 * MM,
    h = 62 * MM;
  page.lineWidth(1).gray(0).dash(null).rect(x, y, w, h);
  const rows: Array<[string, string]> = [
    ["Scene", sheet.scene.title],
    ["Piece", sheet.piece.name],
    ["Date drawn", sheet.piece.dateDrawn],
    ["Scale", `${sheet.scale} (A3)`],
    ["Take", sheet.takeName ?? ""],
    ["Geometry", fidelityLabel(sheet.piece.fidelity).toUpperCase()],
    ["Unchecked", `${sheet.uncheckedCount} dimension(s) marked *`],
    ["Sheet", `${pageNo} of ${pages}`],
  ];
  rows.forEach(([label, value], i) => {
    const ry = y + h - (i + 1) * 7.4 * MM;
    page.lineWidth(0.3).line(x, ry, x + w, ry);
    page.text(x + 2 * MM, ry + 2.2 * MM, 7, label);
    page.text(x + 28 * MM, ry + 2.2 * MM, 8, value.slice(0, 48), label === "Geometry");
  });
}

function dimLabel(sheet: ReadySheet, key: string) {
  const d = sheet.dimensions.find((x) => x.key === key);
  if (!d) return "";
  return `${toMm(d.valueM)} mm${d.checked ? "" : " *"}`;
}

export function drawingPdf(sheet: ReadySheet): Uint8Array {
  const doc = new PdfDocument(`Build sheet - ${sheet.piece.name}`);
  const scale = Number(sheet.scale.split(":")[1]);
  const s = (m: number) => ((m * 1000) / scale) * MM; // metres -> points
  const { width: W, depth: D, height: H } = sheet.overall;

  // Page 1: orthographic views.
  const p1 = doc.addPage();
  p1.text(10 * MM, (PAGE_H - 12) * MM, 14, `Build sheet: ${sheet.piece.name}`, true);
  p1.text(10 * MM, (PAGE_H - 18) * MM, 8, `Dimensions in mm. * = unchecked dimension: verify before cutting. Geometry is ${fidelityLabel(sheet.piece.fidelity)}.`);
  const left = 20 * MM;
  const frontTop = (PAGE_H - 35) * MM;
  const frontBottom = frontTop - s(H);
  const planTop = frontBottom - 22 * MM;
  const ys = Array.from(new Set(sheet.profile.map(([, y]) => y))).filter((y) => y > 1e-9 && y < H - 1e-9);
  const zs = Array.from(new Set(sheet.profile.map(([z]) => z))).filter((z) => z > 1e-9 && z < D - 1e-9);

  // Front view: outline plus step nosings seen from the front.
  p1.lineWidth(1).rect(left, frontBottom, s(W), s(H));
  p1.lineWidth(0.5);
  for (const y of ys) p1.line(left, frontBottom + s(y), left + s(W), frontBottom + s(y));
  p1.text(left, frontTop + 9 * MM, 9, "FRONT", true);
  p1.lineWidth(0.3).line(left, frontTop + 3 * MM, left + s(W), frontTop + 3 * MM);
  p1.text(left + s(W) / 2 - 10 * MM, frontTop + 4.5 * MM, 8, `W ${dimLabel(sheet, "overall_width")}`);
  p1.line(left - 4 * MM, frontBottom, left - 4 * MM, frontTop);
  p1.text(left - 18 * MM, frontBottom + s(H) / 2, 8, `H ${dimLabel(sheet, "overall_height")}`);

  // Plan view: outline plus tread edges, front at the bottom.
  p1.lineWidth(1).rect(left, planTop - s(D), s(W), s(D));
  p1.lineWidth(0.5);
  for (const z of zs) p1.line(left, planTop - s(D) + s(z), left + s(W), planTop - s(D) + s(z));
  p1.text(left, planTop + 3 * MM, 9, "PLAN", true);

  // Side view: the stepped profile, front at the left.
  const sideLeft = left + s(W) + 25 * MM;
  p1.lineWidth(1).polyline(
    sheet.profile.map(([z, y]) => [sideLeft + s(z), frontBottom + s(y)] as [number, number]),
    true,
  );
  p1.text(sideLeft, frontTop + 9 * MM, 9, "SIDE", true);
  p1.lineWidth(0.3).line(sideLeft, frontBottom - 4 * MM, sideLeft + s(D), frontBottom - 4 * MM);
  p1.text(sideLeft + s(D) / 2 - 10 * MM, frontBottom - 9 * MM, 8, `D ${dimLabel(sheet, "overall_depth")}`);
  let note = frontBottom - 16 * MM;
  for (const key of ["tread_depth", "riser_height", "thickness"]) {
    const label = dimLabel(sheet, key);
    if (!label) continue;
    const d = sheet.dimensions.find((x) => x.key === key)!;
    p1.text(sideLeft, note, 8, `${d.label}: ${label}`);
    note -= 5 * MM;
  }
  titleBlock(p1, sheet, 1, 2);

  // Page 2: cut list, isometric and exploded views.
  const p2 = doc.addPage();
  p2.text(10 * MM, (PAGE_H - 12) * MM, 14, `Cut list: ${sheet.piece.name}`, true);
  const cols = [0, 12, 70, 85, 110, 135, 160, 185];
  const header = ["No", "Name", "Qty", "Length", "Width", "Thick.", "Material", "Notes"];
  let ty = (PAGE_H - 24) * MM;
  header.forEach((h, i) => p2.text((10 + cols[i]) * MM, ty, 8, h, true));
  p2.lineWidth(0.3).line(10 * MM, ty - 1.5 * MM, 280 * MM, ty - 1.5 * MM);
  for (const part of sheet.parts) {
    ty -= 5.5 * MM;
    [
      String(part.partNo),
      part.name,
      String(part.quantity),
      `${toMm(part.lengthM)}`,
      `${toMm(part.widthM)}`,
      `${toMm(part.thicknessM)}`,
      part.material,
      part.notes,
    ].forEach((v, i) => p2.text((10 + cols[i]) * MM, ty, 8, v.slice(0, i === 7 ? 40 : 30)));
  }
  ty -= 8 * MM;
  p2.text(10 * MM, ty, 8, `Total sheet material: ${sheet.totals.sheetAreaM2} m2 (${sheet.totals.sheets} x ${sheet.totals.sheetSize} sheets)`, true);
  p2.text(10 * MM, ty - 5 * MM, 8, `Estimated weight: ${sheet.totals.weightKg} kg`, true);

  // Isometric: the primitives of the solid.
  const cos = Math.cos(Math.PI / 6),
    sin = Math.sin(Math.PI / 6);
  const isoScale = Math.min(70 / Math.max(W, D, H), 1000 / scale) * MM;
  const ox = 330 * MM,
    oy = 150 * MM;
  const iso = (x: number, y: number, z: number): [number, number] => [
    ox + (x - z) * cos * isoScale,
    oy + (y + (x + z) * sin) * isoScale,
  ];
  p2.text(300 * MM, 230 * MM, 9, "ISOMETRIC", true);
  p2.lineWidth(0.6);
  for (const prim of sheet.primitives) {
    const x0 = prim.center.x - prim.size.width / 2,
      x1 = prim.center.x + prim.size.width / 2,
      y0 = prim.center.y - prim.size.height / 2,
      y1 = prim.center.y + prim.size.height / 2,
      z0 = prim.center.z - prim.size.depth / 2,
      z1 = prim.center.z + prim.size.depth / 2;
    for (const [a, b] of [
      [[x0, y0, z0], [x1, y0, z0]], [[x0, y1, z0], [x1, y1, z0]], [[x0, y0, z1], [x1, y0, z1]], [[x0, y1, z1], [x1, y1, z1]],
      [[x0, y0, z0], [x0, y1, z0]], [[x1, y0, z0], [x1, y1, z0]], [[x0, y0, z1], [x0, y1, z1]], [[x1, y0, z1], [x1, y1, z1]],
      [[x0, y0, z0], [x0, y0, z1]], [[x1, y0, z0], [x1, y0, z1]], [[x0, y1, z0], [x0, y1, z1]], [[x1, y1, z0], [x1, y1, z1]],
    ] as Array<[[number, number, number], [number, number, number]]>)
      p2.line(...iso(...a), ...iso(...b));
  }

  // Exploded: each part as a flat panel with its number.
  p2.text(10 * MM, 95 * MM, 9, "EXPLODED (numbered parts, not to scale)", true);
  const longest = Math.max(...sheet.parts.map((p) => p.lengthM), 0.001);
  let ex = 10 * MM;
  for (const part of sheet.parts) {
    const w = Math.max((part.lengthM / longest) * 50 * MM, 6 * MM),
      h = Math.max((part.widthM / longest) * 50 * MM, 3 * MM);
    if (ex + w > 290 * MM) break;
    p2.lineWidth(0.6).rect(ex, 20 * MM, w, Math.min(h, 60 * MM));
    p2.text(ex, 20 * MM + Math.min(h, 60 * MM) + 3 * MM, 9, `${part.partNo}  x${part.quantity}`, true);
    ex += w + 8 * MM;
  }
  titleBlock(p2, sheet, 2, 2);
  return doc.toBytes();
}
