import { writeFile } from "node:fs/promises";
import { prepareDrawingProof } from "../../shared/export/print-proof";
import { proofRequest, proofScene } from "../../tests/fixtures/exports/print-proof";

const [out] = process.argv.slice(2);
if (!out) throw new Error("Usage: node --import tsx scripts/receiving/print-proof-fixture.ts OUTPUT.json");
const proof = await prepareDrawingProof(proofScene(), proofRequest);
await writeFile(out, JSON.stringify(proof, null, 2), { flag: "wx" });
console.log(proof.digest);
