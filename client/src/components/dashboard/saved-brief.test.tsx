import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useState } from "react";
import type { BriefDraft } from "@shared/brief-draft";
import { SavedBrief } from "./saved-brief";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it("keeps text typed while a saved draft is being read", async () => {
  let reply!: (response: Response) => void;
  const fetch = vi.fn(() => new Promise<Response>(resolve => { reply = resolve; }));
  vi.stubGlobal("fetch", fetch);
  function Harness() {
    const [brief, setBrief] = useState("");
    return <>
      <textarea aria-label="Brief" value={brief} onChange={event => setBrief(event.target.value)} />
      <SavedBrief projectId="project-one" content={{ brief, discipline: "stage", references: [] }}
        onResume={draft => setBrief(draft.brief)} active={false} disabled={false} />
    </>;
  }
  render(<Harness />);
  fireEvent.click(screen.getByText("Saved draft and experience details"));
  fireEvent.click(screen.getByRole("button", { name: "Resume saved draft" }));
  fireEvent.change(screen.getByRole("textbox", { name: "Brief" }), { target: { value: "Typed during the request" } });
  const stored: BriefDraft = {
    projectId: "project-one", version: 4, brief: "Previously saved",
    discipline: "stage", references: [], fields: { audience: "Families" }, updatedAt: "2026-01-01T00:00:00Z",
  };
  await act(async () => reply(Response.json(stored)));
  expect(screen.getByRole("textbox", { name: "Brief" })).toHaveProperty("value", "Typed during the request");
  expect(screen.getByText("Which draft version should you continue with?")).toBeTruthy();
  expect(fetch).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole("button", { name: "Use saved version" }));
  expect(screen.getByRole("textbox", { name: "Brief" })).toHaveProperty("value", "Previously saved");
  expect(document.activeElement).toBe(screen.getByText("Saved draft and experience details"));
});
