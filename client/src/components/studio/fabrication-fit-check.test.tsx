import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { proposeCadPart } from "@shared/cad-part";
import { checkFabrication } from "@shared/native-cad/fabrication";
import type { SavedCadParams } from "@shared/native-cad/saved";
import { FabricationFitCheck } from "./fabrication-fit-check";

const saved = (phrase = "panel width 3000mm depth 500mm height 18mm", sha = "a"): SavedCadParams => ({
  contract: "scenographist.saved-cad/v1", recipe: proposeCadPart(phrase), recipeSha256: sha.repeat(64), meshSha256: "b".repeat(64),
  featureIds: ["body"], evaluator: "test", operationId: "op", volumeM3: 0.027, displayCenterM: [0, 0, 0], units: "m",
  fidelity: "unreviewed", provenance: "authored",
});
const view = (params = saved()) => <FabricationFitCheck sceneId="s" objectId="o" name="Panel" revision={4} saved={params} />;
const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
function sheet() {
  type("Sheet name", "Ply A"); type("Sheet width (mm)", "2440"); type("Sheet length (mm)", "1220");
  type("Sheet thickness (mm)", "19"); type("Cut allowance per edge (mm)", "3");
}
const run = () => fireEvent.click(screen.getByRole("button", { name: "Check fit", hidden: true }));
const reply = async (_url: unknown, init?: RequestInit) => {
  const body = JSON.parse(String(init?.body));
  return new Response(JSON.stringify(checkFabrication(body.checks, 0.027)));
};

beforeEach(() => sessionStorage.clear());
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it("shows the first conflict, missing inputs and a printable checklist", async () => {
  vi.stubGlobal("fetch", vi.fn(reply));
  render(view());
  sheet(); run();
  expect(await screen.findByText("✕ Does not fit. First conflict: Sheet")).toBeTruthy();
  expect(screen.getByText("? Joint: Verify on site · Missing")).toBeTruthy();
  const list = document.querySelector<HTMLElement>("body > .fit-checklist")!;
  expect(within(list).getByText(/Physical result: pending/)).toBeTruthy();
  expect(within(list).getByText(/Scene revision 4 · CAD recipe aaaaaaaaaaaa · Sheet Ply A/)).toBeTruthy();
});

it("drops the result when an entry or the part changes", async () => {
  vi.stubGlobal("fetch", vi.fn(reply));
  const { rerender } = render(view());
  sheet(); run();
  await screen.findByText(/Does not fit/);
  type("Sheet width (mm)", "3100");
  expect(screen.queryByText(/Does not fit/)).toBeNull();
  run();
  await screen.findByText("? Verify on site");
  rerender(view(saved("panel width 1m depth 500mm height 18mm", "c")));
  expect(screen.queryByText("? Verify on site")).toBeNull();
});

it("ignores a late answer to earlier entries", async () => {
  let answer: (value: Response) => void = () => {};
  const fetch = vi.fn(() => new Promise<Response>(resolve => { answer = resolve; }));
  vi.stubGlobal("fetch", fetch);
  render(view());
  sheet(); run();
  const body = JSON.parse(String((fetch.mock.calls[0] as unknown as [string, RequestInit])[1].body));
  type("Sheet width (mm)", "3100");
  answer(new Response(JSON.stringify(checkFabrication(body.checks, 0.027))));
  await new Promise(resolve => setTimeout(resolve, 20));
  expect(screen.queryByText(/Does not fit/)).toBeNull();
});

it("keeps entries through a failed request and a reopened panel", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => new Response("down", { status: 503 })));
  const first = render(view());
  sheet(); run();
  await waitFor(() => expect(screen.getByRole("alert", { hidden: true }).textContent).toBe("The check could not run. Your entries are kept. Try again."));
  first.unmount();
  render(view());
  expect((screen.getByLabelText("Sheet width (mm)") as HTMLInputElement).value).toBe("2440");
});
