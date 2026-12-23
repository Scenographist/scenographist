import { createRoot } from "react-dom/client";
import { ArCalibrationPanel } from "../../../client/src/components/xr/ar-calibration-panel";
import type { Candidate } from "../../../shared/xr/ar-flow";
import { vec } from "../../../shared/xr/space";
import { MockXr } from "./mock-xr";

const parameters = new URLSearchParams(location.search);
const provenance = { method: "tape" as const, by: "Synthetic survey", at: "2026-12-22T09:00:00Z" };
const candidates: Candidate[] = [0, 1].map((x) => ({
  id: x === 0 ? "A" : "B", label: x === 0 ? "A · Entry mark" : "B · Gallery mark",
  take: vec(x, 0, 0), site: vec(x + 2, 0, 3), unit: "m", provenance, verified: true, accuracy: 0.002,
}));

createRoot(document.getElementById("root")!).render(
  <main className="mx-auto grid max-w-5xl gap-6 p-4 md:grid-cols-2 md:p-8">
    <section aria-label="2D plan" className="self-start rounded border bg-card p-4 font-mono text-xs">
      <h1 className="font-serif text-2xl">Gallery floor plan</h1>
      <p className="text-muted-foreground">Synthetic 1 m reference baseline</p>
      <div className="mx-auto my-4 max-w-80 rounded border bg-background p-4 text-center md:my-12 md:px-8 md:py-12">
        <p className="flex items-center justify-between gap-2"><span>A</span><span className="h-px flex-1 bg-muted-foreground" />1 m<span className="h-px flex-1 bg-muted-foreground" /><span>B</span></p>
      </div>
    </section>
    <ArCalibrationPanel takeId={parameters.get("take") ?? "gallery-a"} candidates={candidates}
      sensors={{ floorNormal: () => vec(0, 1, 0), now: () => "2026-12-22T09:10:00Z", newId: () => "gallery-alignment-1" }}
      xr={new MockXr({ refuse: parameters.has("denied") })} />
  </main>,
);
