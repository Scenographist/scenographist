import { expect, test, type Page } from "@playwright/test";
import { fixtureOwner } from "./fixture-auth";
import { briefDestinationKnown } from "./brief-destination";
import type { BriefDraft } from "../../shared/brief-draft";

const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aWQkAAAAASUVORK5CYII=", "base64");
const brief = "Salon des projections. Entrée de 2 m avec un banc et une sortie sur le côté.";
async function editor(page: Page) {
  await page.goto("/dashboard");
  await briefDestinationKnown(page);
  await page.getByText("Saved draft and experience details", { exact: true }).press("Enter");
  return page.getByRole("region", { name: "Brief", exact: true });
}

test("save, reopen and complete an interrupted experiential draft using the real brief", async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  await fixtureOwner(context, "draft-editor-restart");
  const newProject = await context.request.post("/api/projects", {
    data: { title: "Projection foyer", category: "stage-design", chatType: "concept" },
  });
  expect(newProject.status()).toBe(201);
  const { id } = await newProject.json() as { id: string };
  const page = await context.newPage();
  const first = await editor(page);
  await first.getByRole("textbox", { name: "Brief", exact: true }).fill(brief);
  for (const [name, value] of [
    ["Audience", "Families and invited visitors"], ["Dwell intent", "Pause for 30 seconds"],
    ["Access requirements", "Step-free entrance"], ["Deliverables", "Plan and cue sheet"],
  ]) await first.getByRole("textbox", { name }).fill(value);
  await first.getByRole("combobox", { name: "Venue units" }).selectOption("ft");
  await first.getByTestId("input-reference").setInputFiles({ name: "first.png", mimeType: "image/png", buffer: png });
  await expect(first.getByText("first.png")).toBeVisible();
  await page.route("**/api/assets", route => route.abort("connectionreset"), { times: 1 });
  const second = { name: "second.png", mimeType: "image/png", buffer: Buffer.concat([png, Buffer.from("second")]) };
  await first.getByTestId("input-reference").setInputFiles(second);
  await expect(page.getByText("Upload failed")).toBeVisible();
  await first.getByRole("button", { name: "Save draft", exact: true }).press("Enter");
  await expect(first.getByText("Draft saved.", { exact: true })).toBeVisible();
  const savedAuth = await context.storageState();
  await context.close();

  const reopened = await browser.newContext({ storageState: savedAuth, viewport: { width: 390, height: 844 } });
  try {
    const again = await editor(await reopened.newPage());
    await again.getByRole("button", { name: "Resume saved draft" }).press("Enter");
    await expect(again.getByText("Saved draft reloaded.")).toBeVisible();
    await expect(again.getByRole("textbox", { name: "Brief", exact: true })).toHaveValue(brief);
    await expect(again.getByRole("combobox", { name: "Venue units" })).toHaveValue("ft");
    await expect(again.getByText("Saved reference 1", { exact: true })).toBeVisible();
    await again.getByTestId("input-reference").setInputFiles(second);
    await expect(again.getByText("second.png")).toBeVisible();
    await again.getByRole("button", { name: "Save draft", exact: true }).press("Enter");
    await expect(again.getByText("Draft saved.", { exact: true })).toBeVisible();
    const result = await (await reopened.request.get(`/api/projects/${id}/brief-draft`)).json() as BriefDraft;
    expect(result.version).toBe(2);
    expect(result.references.map(reference => reference.status)).toEqual(["ready", "ready"]);
    expect(result.fields).toEqual({
      audience: "Families and invited visitors", dwell: "Pause for 30 seconds",
      access: "Step-free entrance", deliverables: "Plan and cue sheet", units: "ft",
    });
    for (const [index, metres] of [2, 2.2].entries()) {
      const bound = await reopened.request.post(`/api/projects/${id}/brief-draft/assertions`, { data: {
        baseVersion: result.version + index, mutationId: crypto.randomUUID(),
        change: { kind: "bind", decision: {
          id: `opening-${index}`, locator: { kind: "brief-text", start: 0, end: 20 },
          intent: { role: "dimension", axis: "width", metres, metresPerUnit: 1 },
          confidence: "unverified", outputIds: ["opening"],
        } },
      } });
      expect(bound.status()).toBe(200);
    }
    await again.getByRole("button", { name: "Resume saved draft" }).press("Enter");
    const evidence = again.getByRole("region", { name: "Saved reference evidence" });
    await expect(evidence).toContainText("Conflicting width: 2.00 m / 2.20 m");
    // #551: settle it by keyboard. Focus stays on the outcome and the draft can still be saved.
    await evidence.getByRole("textbox", { name: "Reason (optional)" }).fill("Measured on site");
    await expect(evidence.getByRole("button", { name: "Keep current · 2.00 m" })).toBeEnabled();
    await evidence.getByRole("button", { name: "Propose change · 2.20 m" }).press("Enter");
    const outcome = evidence.getByText("2.20 m from Brief excerpt confirmed.");
    await expect(outcome).toBeFocused();
    await expect(evidence.getByRole("group")).toHaveCount(0);
    await again.getByRole("button", { name: "Save draft", exact: true }).press("Enter");
    await expect(again.getByText("Draft saved.", { exact: true })).toBeVisible();
    const settled = await (await reopened.request.get(`/api/projects/${id}/brief-draft`)).json() as BriefDraft;
    expect(settled.assertionConflicts).toEqual([]);
    expect(settled.assertions).toMatchObject([
      { id: "opening-0", status: "dismissed", rationale: "Measured on site" },
      { id: "opening-1", status: "confirmed", rationale: "Measured on site" },
    ]);
  } finally {
    await reopened.close();
  }
});
