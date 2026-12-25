import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import type { SceneUsage } from "@shared/schema";
import { UsagePanel, creditsLabel } from "./dashboard";

afterEach(cleanup);
const row = (over: Partial<SceneUsage>): SceneUsage => ({ sceneId: "s", title: "Stage", credits: null, objects: 0, worlds: 0, sceneObjects: 4, generatedObjects: 0, generatedWorlds: 0, jobs: 0, unpricedJobs: 0, ...over });
const label = (over: Partial<SceneUsage>, available = true) => creditsLabel(row(over), available, available ? "credits" : null);

it("tells a known zero, an unrecorded cost and an unavailable one apart", () => {
  expect(label({})).toBe("0 credits · no jobs");
  expect(label({ jobs: 2, credits: 5 })).toBe("5 credits");
  expect(label({ jobs: 1, unpricedJobs: 1 })).toBe("Not recorded");
  expect(label({ jobs: 3, unpricedJobs: 1, credits: 5 })).toBe("5 credits + 1 not recorded");
  expect(label({ jobs: undefined }, false)).toBe("Unavailable");
  // An older server without job counts never reads as zero.
  expect(label({ jobs: undefined })).toBe("Unavailable");
});

it("names each count, so four free boxes do not read as zero objects", () => {
  render(<UsagePanel error={null} data={{ available: true, unit: "credits", rows: [row({})] }} />);
  const table = screen.getByRole("table", { name: "Cost per scene" });
  expect(within(table).getAllByRole("columnheader").map((h) => h.textContent)).toEqual(["Scene", "Objects in scene", "Generated objects", "Generated worlds", "Credits quoted"]);
  expect(within(table).getAllByRole("cell").map((c) => c.textContent)).toEqual(["Stage", "4", "0", "0", "0 credits · no jobs"]);
  expect(table.textContent).not.toContain("—");
});

it("keeps the scene count when job costs cannot be read", () => {
  render(<UsagePanel error={null} data={{ available: false, unit: null, rows: [row({ generatedObjects: undefined, generatedWorlds: undefined, jobs: undefined, unpricedJobs: undefined })] }} />);
  expect(screen.getAllByRole("cell").map((c) => c.textContent)).toEqual(["Stage", "4", "Unavailable", "Unavailable", "Unavailable"]);
  expect(screen.getByText(/unavailable, not zero/)).toBeTruthy();
});
