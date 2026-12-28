import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { SiteReview } from "./site-review";

afterEach(() => { cleanup(); localStorage.clear(); });

it("asks for the survey to be checked again after any number changes (#385)", () => {
  render(<SiteReview takeId="take-a" stage={() => null} />);
  const details = screen.getByText("AR on site").closest("details")!;
  details.open = true;
  fireEvent(details, new Event("toggle"));
  const survey = within(screen.getByRole("region", { name: "Survey" }));
  const type = (box: ReturnType<typeof within>, label: string | RegExp, value: string) => fireEvent.change(box.getByLabelText(label), { target: { value } });
  type(survey, "Measured with", "tape");
  type(survey, /Survey accuracy/, "0.01");
  type(survey, /Pointing accuracy/, "0.02");
  ["First mark", "Second mark", "Check mark"].forEach((name, i) => {
    const mark = within(survey.getByRole("group", { name }));
    for (const field of ["Take x", "Take z", "Site x", "Site z"]) type(mark, field, String(i));
  });
  const checked = survey.getByLabelText<HTMLInputElement>(/I checked these numbers/);
  fireEvent.click(checked);
  expect(screen.getByRole("button", { name: "Open AR" })).toBeTruthy();
  type(within(survey.getByRole("group", { name: "Second mark" })), "Site height", "0.4");
  expect(checked.checked).toBe(false);
  expect(screen.queryByRole("button", { name: "Open AR" })).toBeNull();
});
