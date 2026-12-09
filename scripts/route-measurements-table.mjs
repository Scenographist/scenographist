// Print the #157 route-measurement JSON as a markdown table (medians over samples).
// Usage: node scripts/route-measurements-table.mjs <report.json>
import { readFileSync } from "node:fs";

const report = JSON.parse(readFileSync(process.argv[2], "utf8"));
const median = (xs) => {
  const v = xs.filter((x) => typeof x === "number").sort((a, b) => a - b);
  if (!v.length) return null;
  const m = Math.floor(v.length / 2);
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
};
const kb = (b) => (b === null ? "n/a" : b >= 1e6 ? `${(b / 1e6).toFixed(2)} MB` : `${(b / 1e3).toFixed(1)} kB`);
const ms = (x) => (x === null ? "n/a" : `${Math.round(x).toLocaleString("en-US")} ms`);
const range = (xs, f) => {
  const v = xs.filter((x) => typeof x === "number");
  return v.length > 1 ? ` (${f(Math.min(...v))}–${f(Math.max(...v))})` : "";
};

console.log(`Recorded ${report.recordedAt} · commit \`${report.app.commit.slice(0, 12)}\`${report.app.dirty ? " (dirty)" : ""} · ${report.browser.name} ${report.browser.version} · ${report.browser.renderer?.renderer ?? "renderer n/a"}`);
console.log(`Network: ${report.network.profile} (${report.network.description}) · samples: ${report.method.samples} · ${report.label}\n`);
console.log("| Route | Load | Wire bytes (median, range) | Bytes at first editable | First editable frame | Large asset visible | Peak JS heap |");
console.log("| --- | --- | --- | --- | --- | --- | --- |");
for (const row of report.rows)
  for (const load of ["cold", "warm"]) {
    const s = row[load];
    const pick = (k) => s.map((x) => x[k]);
    console.log(
      `| ${row.route} | ${load} | ${kb(median(pick("wireBytesSettled")))}${range(pick("wireBytesSettled"), kb)} | ${kb(median(pick("wireBytesAtFirstEditable")))} | ${ms(median(pick("firstEditableMs")))}${range(pick("firstEditableMs"), ms)} | ${ms(median(pick("contentVisibleMs")))}${range(pick("contentVisibleMs"), ms)} | ${kb(median(pick("peakJsHeapBytes")))} |`,
    );
  }
console.log("\n| Route | Orbit frames | p50 | p95 | max | > 50 ms | Resume: next frame | Resume: frozen edit visible |");
console.log("| --- | --- | --- | --- | --- | --- | --- | --- |");
for (const row of report.rows)
  if (row.orbit)
    console.log(
      `| ${row.route} | ${row.orbit.frames} | ${ms(row.orbit.p50Ms)} | ${ms(row.orbit.p95Ms)} | ${ms(row.orbit.maxMs)} | ${row.orbit.over50Ms} | ${ms(row.backgroundResume.nextFrameMs)} | ${row.backgroundResume.recovered ? ms(row.backgroundResume.editVisibleMs) : "not recovered"} |`,
    );
console.log("\nCold transfer by category (first sample, Resource Timing):\n");
for (const row of report.rows)
  console.log(`- ${row.route}: ${Object.entries(row.cold[0].transfer).map(([c, v]) => `${c} ${kb(v.bytes)} (${v.requests})`).join(", ")}`);
console.log(`\nUnsupported: ${report.unsupported.join(" ")}`);
