/** The go-live checklist tells the owner which Stripe events to send. It must be the list the Worker handles (#1203). */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");

test("the checklist names exactly the Stripe events the Worker handles", () => {
  const listed = /```\n([a-z_.\n]+)```/.exec(read("docs/billing-live-configuration-checklist.md"))[1].trim().split("\n");
  const handled = ["worker/routes/billing.ts", "worker/services/stripe-credits.ts"].flatMap((path) => [...read(path).matchAll(/case "([a-z_]+\.[a-z_.]+)":/g)].map((m) => m[1]));
  assert.deepEqual(listed.toSorted(), [...new Set(handled)].sort());
});
