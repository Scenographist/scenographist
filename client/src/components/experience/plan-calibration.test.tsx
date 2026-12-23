import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import "@shared/lens/experience/registration";
import { applyOps, type Scene, type SceneOp } from "@shared/scene";
import { venueCalibrationOf } from "@shared/lens/experience/venue-calibration";
import { PlanCalibration } from "./plan-calibration";

const empty: Scene = {
  id: "s", projectId: "p", title: "Hall", discipline: "stage", revision: 1, settings: {},
  bounds: { width: 10, depth: 10, height: 5 }, objects: [],
};
const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const plan = (text: string, name = "hall.pdf") => new File([text], name, { type: "application/pdf" });
const choose = (file: File) => fireEvent.change(document.querySelector("input[type=file]")!, { target: { files: [file] } });
function references(checkpoint: string) {
  const rows = [["Reference A", "100", "100", "0", "0"], ["Reference B", "500", "100", "4", "0"], ["Checkpoint", "100", "300", "0", checkpoint]];
  for (const [name, px, pz, sx, sz] of rows) {
    type(`${name} on plan: across`, px); type(`${name} on plan: down`, pz);
    type(`${name} on site: across (m)`, sx); type(`${name} on site: down (m)`, sz);
  }
}
async function start(checkpoint: string, onEdit: (ops: SceneOp[]) => void = () => {}) {
  const view = render(<PlanCalibration scene={empty} onEdit={onEdit} disabled={false} />);
  click("Calibrate venue plan");
  choose(plan("one"));
  await screen.findByLabelText("Survey date");
  type("Survey date", "2026-12-20"); type("Measurements are for", "Wall panels"); type("Largest error allowed (mm)", "20");
  references(checkpoint);
  click("Check calibration");
  return view;
}

beforeEach(() => sessionStorage.clear());
afterEach(cleanup);

it("saves an accepted calibration and then reads it as saved", async () => {
  const onEdit = vi.fn();
  const { rerender } = await start("2", onEdit);
  expect(screen.getByText("✓ Good enough to measure. The checkpoint is off by 0 mm; you allowed 20 mm.")).toBeTruthy();
  click("Save calibration");
  const scene = applyOps(empty, onEdit.mock.calls[0][0]);
  expect(venueCalibrationOf(scene)?.registration).toBe("within-tolerance");
  expect(screen.getByText("Not saved")).toBeTruthy();
  rerender(<PlanCalibration scene={scene} onEdit={onEdit} disabled={false} />);
  expect(screen.getByText("Saved in this scene")).toBeTruthy();
});

it("keeps a rejected plan out of measuring, but allows it as a picture", async () => {
  const onEdit = vi.fn();
  await start("2.3", onEdit);
  expect(screen.getByText(/✕ Rejected for measuring. The checkpoint is off by 300 mm/)).toBeTruthy();
  expect(screen.queryByText("Measure on the plan")).toBeNull();
  const save = screen.getByRole("button", { name: "Save as picture only" }) as HTMLButtonElement;
  expect(save.disabled).toBe(true);
  fireEvent.click(screen.getByLabelText(/looks right as a picture/));
  expect(save.disabled).toBe(false);
  fireEvent.click(save);
  expect(venueCalibrationOf(applyOps(empty, onEdit.mock.calls[0][0]))).toMatchObject({ registration: "rejected", visuallyAccepted: true });
});

it("fixes the allowed error once checked, until the checkpoint is measured again", async () => {
  await start("2.3");
  expect(screen.getByLabelText("Largest error allowed (mm)").closest("fieldset")!.disabled).toBe(true);
  click("Change these and measure the checkpoint again");
  expect((screen.getByLabelText("Checkpoint on site: down (m)") as HTMLInputElement).value).toBe("");
  type("Largest error allowed (mm)", "500");
  click("Check calibration");
  expect(screen.getByRole("alert").textContent).toBe("Enter where Checkpoint was measured on site.");
});

it("asks before a different file replaces the scan, and clears its marks", async () => {
  await start("2");
  choose(plan("two", "hall-2.pdf"));
  expect((await screen.findByRole("alert")).textContent).toMatch(/hall-2.pdf is a different scan/);
  click("Keep the earlier scan");
  expect((screen.getByLabelText("Reference B on plan: across") as HTMLInputElement).value).toBe("500");
  choose(plan("two", "hall-2.pdf"));
  await screen.findByRole("alert");
  click("Recheck with this scan");
  expect((screen.getByLabelText("Reference B on plan: across") as HTMLInputElement).value).toBe("");
  expect(screen.getByText(/hall-2.pdf · scan 2/)).toBeTruthy();
  expect(screen.queryByText(/Good enough to measure/)).toBeNull();
});

it("keeps the entries when a file can't be read", async () => {
  await start("2");
  const file = plan("three");
  file.arrayBuffer = () => Promise.reject(new DOMException("denied", "NotReadableError"));
  choose(file);
  expect((await screen.findByRole("alert")).textContent).toMatch(/Your entries are kept/);
  expect((screen.getByLabelText("Reference B on plan: across") as HTMLInputElement).value).toBe("500");
});
