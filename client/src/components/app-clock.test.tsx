import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { AppClock } from "./app-chrome";

afterEach(cleanup);

it("keeps the top bar clock on one line next to header actions such as Takes", () => {
  render(<AppClock />);
  const clock = screen.getByLabelText("Local time");
  expect(clock.className.split(/\s+/)).toContain("whitespace-nowrap");
  expect(clock.className.split(/\s+/)).toContain("tabular-nums");
});
