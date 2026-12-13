import { expect, it } from "vitest";
import "../../shared/registrations";
import { parseCsv } from "../services/export/csv";
import { ROUTE_HEADER, visitorRouteCsv } from "../../shared/lens/experience/packs";
import { EXPERIENCE_KEY, reorderExperienceStops } from "../../shared/lens/experience/saved";
import type { Scene } from "../../shared/scene";
import { namesakePlan } from "../../tests/fixtures/experience/namesakes";

// Read-only readback of the installer route sheet (#140) for the synthetic namesake fixture (#136):
// the generator is called as the export does; no export or handoff code is changed.
it("lists namesake rooms by zone ID in the saved stop order and marks only a true revisit", () => {
  const scene: Scene = { id: "namesake-scene", projectId: "p", title: "Two galleries and an exit", discipline: "stage", bounds: { width: 20, depth: 20, height: 8 }, revision: 7, settings: {}, objects: [] };
  const plan = namesakePlan(scene);
  scene.settings[EXPERIENCE_KEY] = reorderExperienceStops(plan, "route-1", ["stop-a", "stop-exit", "stop-a2", "stop-b"]);
  const text = visitorRouteCsv(scene, { revision: scene.revision, take: null });
  const [header, ...rows] = parseCsv(text.replace(/^﻿/, "")).filter((r) => r.length > 1);
  expect(header).toEqual(ROUTE_HEADER);
  const col = (name: string) => header.indexOf(name);
  const pick = (r: string[]) => [r[col("Route ID")], r[col("Stop")], r[col("Stop ID")], r[col("Zone ID")], r[col("Zone")], r[col("Revisit")]];
  expect(rows.map(pick)).toEqual([
    ["route-1", "1", "stop-a", "zone-a", "Gallery", "no"],
    ["route-1", "2", "stop-exit", "zone-exit", "Exit", "no"],
    ["route-1", "3", "stop-a2", "zone-a", "Gallery", "yes"],
    // Same label, different room: not a revisit, distinguished by Zone ID.
    ["route-1", "4", "stop-b", "zone-b", "Gallery", "no"],
    ["route-2", "1", "r2-exit", "zone-exit", "Exit", "no"],
    ["route-2", "2", "r2-b", "zone-b", "Gallery", "no"],
    ["route-2", "3", "r2-a", "zone-a", "Gallery", "no"],
  ]);
  // Both routes share a name; their IDs keep them apart in the sheet.
  expect(new Set(rows.map((r) => r[col("Route")]))).toEqual(new Set(["Tour"]));
});
