import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import type { TriedValue } from "@shared/workspace-repairs";
import { TriedValues } from "./tried-values";

afterEach(cleanup);
const rule = (ruleId: string, required: number, actual: number | null) => ({ ruleId, rule: "minimum-width" as const, requirement: `Rule ${ruleId}`, objectIds: ["a"], required, actual, unit: "m" as const,
  status: actual === null ? "unknown" as const : actual < required ? "violated" as const : "satisfied" as const });

it("says for each value which rule refused it, and what it needed and got", () => {
  const tried: TriedValue[] = [
    { value: 2, passes: false, rules: [rule("route", 3, 2), rule("exit", 1, 2)], other: ["a and b overlap"] },
    { value: 1, passes: true, rules: [rule("route", 3, 3), rule("exit", 1, 1)], other: [] },
  ];
  const { container } = render(<TriedValues tried={tried} />);
  container.querySelector("details")!.open = true;
  const [first, second] = Array.from(screen.getByRole("list", { name: "Values checked" }).children) as HTMLElement[];
  expect(within(first).getByText("2.000 m, as you asked: refused")).toBeTruthy();
  expect(within(first).getAllByRole("listitem").map((e) => e.textContent)).toEqual(["Rule route (route): needs 3.000 m, gets 2.000 m", "a and b overlap", "Requirements met: 1 of 2"]);
  expect(second.textContent).toBe("1.000 m: passes every checkRequirements met: 2 of 2");
});
it("shows nothing when no value was checked", () => {
  expect(render(<TriedValues tried={[]} />).container.innerHTML).toBe("");
});
