import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { modelLoaded, stillWanted, useFailedModels, useModelFailureNotice, withFailure, withoutFailure, type ModelFailure } from "./model-failures";

const failure = (id: string, message = "Asset HTTP 404"): ModelFailure => ({ id, name: id, asset: `${id}.glb`, message });
afterEach(cleanup);

it("keeps one line per object, says a missing file in words and keeps the array when nothing changed", () => {
  const one = withFailure([], failure("Bench"));
  expect(one).toEqual([{ id: "Bench", name: "Bench", asset: "Bench.glb", message: "model file is missing" }]);
  expect(withFailure(one, failure("Bench"))).toBe(one);
  expect(withFailure(one, failure("Bench", "not GLB"))).toHaveLength(1);
  expect(withoutFailure(one, "Other")).toBe(one);
  expect(withoutFailure(one, "Bench")).toEqual([]);
  expect(stillWanted(one, new Map([["Bench", "Bench.glb"]]))).toBe(one);
  expect(stillWanted(one, new Map([["Bench", "new.glb"]]))).toEqual([]);
});

it("one of two views of a scene shows the notice, and the lists mark each object while a view reports it", () => {
  function View({ id, failures, apart = false }: { id: string; failures: ModelFailure[]; apart?: boolean }) {
    return useModelFailureNotice(failures, apart) && failures.length ? <p>{id}</p> : null;
  }
  function Marks({ asset = "Bench.glb" }: { asset?: string }) {
    const failed = useFailedModels();
    return <output>{failed({ id: "Bench", asset }) ? "Bench" : ""}</output>;
  }
  const failed = withFailure([], failure("Bench")), apart = withFailure([], failure("Take"));
  const ui = (plan: ModelFailure[] | null) => <>{plan && <View id="plan" failures={plan} />}<View id="3d" failures={failed} /><View id="take" failures={apart} apart /><Marks /></>;
  const { rerender } = render(ui([]));
  expect(screen.getByText("3d")).toBeTruthy();
  expect(screen.getByRole("status").textContent).toBe("Bench");
  // The view that spoke first keeps the notice.
  rerender(ui(failed));
  expect(screen.queryByText("plan")).toBeNull();
  expect(screen.getByText("3d")).toBeTruthy();
  expect(screen.getByText("take")).toBeTruthy();
  rerender(ui(null));
  expect(screen.getByText("3d")).toBeTruthy();
  // The list still says so once no view is on screen, for this file only, until it loads.
  cleanup();
  const list = render(<Marks />);
  expect(screen.getByRole("status").textContent).toBe("Bench");
  list.rerender(<Marks asset="replacement.glb" />);
  expect(screen.getByRole("status").textContent).toBe("");
  list.rerender(<Marks />);
  // An older take's file loading says nothing about the current one.
  act(() => modelLoaded("Bench", "older.glb"));
  expect(screen.getByRole("status").textContent).toBe("Bench");
  act(() => modelLoaded("Bench", "Bench.glb"));
  expect(screen.getByRole("status").textContent).toBe("");
});

it("a view that reports the same failures in a new array does not redraw forever", () => {
  // React replays a queued update with a fresh array while a redraw is pending.
  function View() { return useModelFailureNotice([failure("Flat", "Asset has an empty bounding box")], false) ? <p>flat</p> : null; }
  render(<View />);
  expect(screen.getByText("flat")).toBeTruthy();
});
