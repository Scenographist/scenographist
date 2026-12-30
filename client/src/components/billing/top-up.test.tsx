// Buying credits and what became of a purchase, against synthetic accounts and made-up packs only. No Stripe page is opened.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { onlineManager, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { CreditOffers } from "@shared/credit-account";
import { PurchaseResult } from "@/components/billing/purchase-result";
import { AddCredits } from "@/components/billing/top-up-dialog";
import { PURCHASE_CHECKS_MS } from "@/hooks/use-credit-account";
import { stripeRedirect } from "@/lib/plan-checkout";
import { queryClient } from "@/lib/queryClient";

const M = 1_000_000, ID = "cs_test_synthetic";
const onSale = (extra: Partial<CreditOffers> = {}): CreditOffers => ({
  offered: true, reason: "ok", expiresAfterDays: null,
  packs: [{ id: "few", credits: 7, amount: 1100, currency: "eur" }, { id: "many", credits: 7000, amount: 990_050, currency: "eur" }], ...extra,
});
const closedShop: CreditOffers = { offered: false, reason: "price_missing", packs: [], expiresAfterDays: null };
const refused = (status: number, error: string) => () => Response.json({ error }, { status });

type Answer = object | (() => Response | Promise<Response>);
let offers: Answer, purchase: Answer, balance: object, buy: () => Response | Promise<Response>;
let asked: string[], bought: { packId: string; operationId: string }[], go: ReturnType<typeof vi.fn<(url: string) => void>>;
const reply = async (answer: Answer): Promise<Response> => typeof answer === "function" ? (answer as () => Response)() : Response.json(answer);

beforeEach(() => {
  offers = onSale(); purchase = { state: "confirming", paid: false };
  balance = { status: "unfunded", unit: "microcredits", available: null, reserved: null, spent: null };
  buy = () => Response.json({ url: "https://checkout.stripe.test/one" });
  asked = []; bought = [];
  go = vi.fn<(url: string) => void>();
  vi.spyOn(stripeRedirect, "go").mockImplementation(go);
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    asked.push(url);
    if (init?.method === "POST") { bought.push(JSON.parse(String(init.body))); return buy(); }
    if (url.endsWith("/top-ups")) return reply(offers);
    return url.includes("/purchases/") ? reply(purchase) : reply(balance);
  }));
  queryClient.setQueryData(["/api/auth/user"], { id: "ada", email: "ada@example.test", subscriptionTier: "concept" });
});
afterEach(() => {
  cleanup();
  queryClient.clear();
  onlineManager.setOnline(true);
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  window.history.replaceState(null, "", "/");
});

const shop = (listed = false) => render(<QueryClientProvider client={queryClient}><AddCredits listed={listed} /></QueryClientProvider>);
const open = async () => { const button = await screen.findByRole("button", { name: "Add credits" }); button.focus(); fireEvent.click(button); return screen.findByRole("dialog", { name: "Add credits" }); };
const press = () => fireEvent.click(screen.getByRole("button", { name: "Continue to payment" }));
const problem = () => screen.getByTestId("top-up-problem").textContent;
const returned = (id = ID) => {
  window.history.replaceState(null, "", `/settings?purchase=${id}`);
  render(<QueryClientProvider client={queryClient}><h2 id="settings-plan" tabIndex={-1}>Plan and tokens</h2><PurchaseResult /></QueryClientProvider>);
};
const result = () => screen.getByTestId("purchase-result");
const checks = () => asked.filter((url) => url.includes("/purchases/")).length;

it("offers nothing while credits are not on sale, and says only that", async () => {
  offers = closedShop;
  shop(true);
  await waitFor(() => expect(screen.getByTestId("credit-offers").textContent).toBe("Credits are not on sale yet."));
  expect(screen.queryByRole("button")).toBeNull();
  expect(screen.queryByRole("list")).toBeNull();
});

it.each([["a price it cannot show", onSale({ packs: [{ id: "few", credits: 7, amount: 1100, currency: "???" }] })], ["an empty list", onSale({ packs: [] })]])("sells nothing for %s", async (_, answer) => {
  offers = answer;
  shop();
  await waitFor(() => expect(screen.getByTestId("credit-offers").textContent).toBe("Credits are not on sale yet."));
  expect(screen.queryByRole("button")).toBeNull();
});

it("does not say that credits are not on sale when it could not ask, and keeps the button while it asks again", async () => {
  offers = refused(500, "boom");
  shop();
  await waitFor(() => expect(screen.getByTestId("credit-offers").textContent).toBe("Could not check whether credits are on sale."));
  const again = screen.getByRole("button");
  let answer = (_: Response) => {};
  offers = () => new Promise<Response>((resolve) => { answer = resolve; });
  again.focus();
  await act(async () => again.click());
  expect(document.activeElement).toBe(again);
  await act(async () => answer(Response.json(onSale())));
  expect(await screen.findByRole("button", { name: "Add credits" })).toBeTruthy();
});

it("shows the server's amounts, prices and expiry, and what one purchase means", async () => {
  offers = onSale({ expiresAfterDays: 90 });
  balance = { status: "funded", unit: "microcredits", available: 0, reserved: 0, spent: 5 * M, debt: 2 * M, frozen: false, lots: [] };
  shop(true);
  expect(within(await screen.findByRole("list", { name: "Credits on sale" })).getAllByRole("listitem").map((li) => li.textContent)).toEqual(["7 credits€11", "7,000 credits€9,900.50"]);
  const dialog = await open();
  const radios = within(dialog).getAllByRole("radio") as HTMLInputElement[];
  expect(radios.map((radio) => [radio.closest("label")!.textContent, radio.checked])).toEqual([["7 credits€11", true], ["7,000 credits€9,900.50", false]]);
  expect(dialog.textContent).toContain("Credits you buy expire 90 days after the payment.");
  expect(dialog.textContent).toContain("Nothing is bought again on its own.");
  await waitFor(() => expect(dialog.textContent).toContain("You owe 2 credits. What you buy covers that first."));
  expect(dialog.textContent).not.toMatch(/token|before tax|receipt/i);
  fireEvent.click(radios[1]);
  expect(dialog.textContent).toContain("€9,900.50 for 7,000 credits");
  expect(bought).toEqual([]);
});

it("sends one purchase for a double press, and opens its payment page", async () => {
  shop();
  await open();
  const submit = screen.getByRole("button", { name: "Continue to payment" });
  act(() => { submit.click(); submit.click(); });
  await waitFor(() => expect(go).toHaveBeenCalledWith("https://checkout.stripe.test/one"));
  fireEvent.click(screen.getByRole("button", { name: "Opening the payment page…" }));
  expect(bought).toHaveLength(1);
  expect(bought[0]).toEqual({ packId: "few", operationId: expect.stringMatching(/^[A-Za-z0-9_-]{16,100}$/) });
  // Back shows this page again as it was left: it can be pressed again, as a new purchase.
  act(() => void window.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: true })));
  press();
  await waitFor(() => expect(bought).toHaveLength(2));
  expect(bought[1].operationId).not.toBe(bought[0].operationId);
});

it("repeats the same purchase only when no answer came, and starts a new one after an answer or another choice", async () => {
  shop();
  const dialog = await open();
  const submit = within(dialog).getByRole("button", { name: "Continue to payment" });
  submit.focus();
  buy = () => { throw new TypeError("Failed to fetch"); };
  press();
  await waitFor(() => expect(problem()).toBe("Scenographist could not be reached. Check your connection and try again. Nothing was charged."));
  expect(document.activeElement).toBe(submit);
  buy = refused(504, "The payment provider did not answer. Try again in a moment.");
  press();
  await waitFor(() => expect(problem()).toBe("The payment provider did not answer. Try again in a moment. Nothing was charged."));
  buy = refused(502, "Payment provider request failed");
  press();
  await waitFor(() => expect(problem()).toBe("Payment provider request failed. Nothing was charged."));
  press();
  await waitFor(() => expect(bought).toHaveLength(4));
  const ids = bought.map((b) => b.operationId);
  expect([ids[1], ids[2]]).toEqual([ids[0], ids[0]]);
  expect(ids[3]).not.toBe(ids[0]);
  await waitFor(() => expect(problem()).not.toBe(""));
  buy = () => { throw new TypeError("Failed to fetch"); };
  press();
  await waitFor(() => expect(bought).toHaveLength(5));
  await waitFor(() => expect(problem()).not.toBe(""));
  fireEvent.click(within(dialog).getAllByRole("radio")[1]);
  expect(problem()).toBe("");
  press();
  await waitFor(() => expect(bought).toHaveLength(6));
  expect(bought[5]).toMatchObject({ packId: "many" });
  expect(bought[5].operationId).not.toBe(bought[4].operationId);
  expect(go).not.toHaveBeenCalled();
});

it.each([
  "A payment on this account is disputed. Nothing was charged.",
  "You can buy credits 3 times in 24 hours. Nothing was charged.",
  "An account can hold at most 50 credits, and this amount would pass that. Nothing was charged.",
])("shows the server's reason and keeps the choice: %s", async (reason) => {
  buy = refused(409, reason);
  shop();
  const dialog = await open();
  fireEvent.click(within(dialog).getAllByRole("radio")[1]);
  press();
  await waitFor(() => expect(problem()).toBe(reason));
  expect((within(dialog).getAllByRole("radio")[1] as HTMLInputElement).checked).toBe(true);
  expect(go).not.toHaveBeenCalled();
});

it("does not open the payment page of a purchase that was closed meanwhile", async () => {
  let answer = (_: Response) => {};
  buy = () => new Promise<Response>((resolve) => { answer = resolve; });
  shop();
  await open();
  press();
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  await act(async () => answer(Response.json({ url: "https://checkout.stripe.test/late" })));
  expect(go).not.toHaveBeenCalled();
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "Add credits" })));
});

it("keeps the focus on the amount when Enter there submits, and changes nothing until the answer", async () => {
  let answer = (_: Response) => {};
  buy = () => new Promise<Response>((resolve) => { answer = resolve; });
  shop();
  const dialog = await open();
  const [few, many] = within(dialog).getAllByRole("radio") as HTMLInputElement[];
  few.focus();
  fireEvent.submit(few.form!);
  await screen.findByRole("button", { name: "Opening the payment page…" });
  // jsdom keeps the focus on a control that is disabled; a browser drops it.
  expect([document.activeElement, few.matches(":disabled")]).toEqual([few, false]);
  fireEvent.click(many);
  expect([few.checked, many.checked]).toEqual([true, false]);
  await act(async () => answer(refused(409, "You can buy credits 3 times in 24 hours. Nothing was charged.")()));
  expect(problem()).toBe("You can buy credits 3 times in 24 hours. Nothing was charged.");
  expect(document.activeElement).toBe(few);
});

it("shows nothing about a purchase without one in the address", () => {
  render(<QueryClientProvider client={queryClient}><PurchaseResult /></QueryClientProvider>);
  expect(screen.queryByTestId("purchase-result")).toBeNull();
  expect(asked).toEqual([]);
});

it("says added only when the server does, then reads the balance again and stops asking", async () => {
  vi.useFakeTimers();
  returned();
  expect(document.activeElement).toBe(within(result()).getByRole("status"));
  expect(result().textContent).toContain("Checking your payment…");
  await act(async () => { await vi.advanceTimersByTimeAsync(1); });
  expect(result().textContent).toContain("Your payment is being confirmed.");
  expect(result().textContent).not.toMatch(/added\./);
  purchase = { state: "added", microcredits: 7 * M };
  const refresh = vi.spyOn(queryClient, "invalidateQueries");
  await act(async () => { await vi.advanceTimersByTimeAsync(PURCHASE_CHECKS_MS[0]); });
  expect(result().textContent).toContain("Paid. 7 credits were added.");
  expect(refresh).toHaveBeenCalledWith({ queryKey: ["/api/billing/credits"] });
  await act(async () => { await vi.advanceTimersByTimeAsync(600_000); });
  expect(checks()).toBe(2);
  // Reloading asks the server again.
  expect(window.location.search).toBe(`?purchase=${ID}`);
});

it("stops asking after a while, says so, and asks again by hand", async () => {
  vi.useFakeTimers();
  returned();
  await act(async () => { await vi.advanceTimersByTimeAsync(600_000); });
  expect(checks()).toBe(PURCHASE_CHECKS_MS.length + 1);
  expect(result().textContent).toContain("Your payment is not confirmed yet.");
  expect(result().textContent).toContain("Do not pay again");
  expect(result().textContent).not.toMatch(/(are|will be) added/);
  // The slow payment failed in the end.
  purchase = { state: "failed" };
  await act(async () => { fireEvent.click(within(result()).getByRole("button", { name: "Check again" })); await vi.advanceTimersByTimeAsync(1); });
  expect(result().textContent).toContain("The payment did not go through.No credits were added.");
  await act(async () => { await vi.advanceTimersByTimeAsync(600_000); });
  expect(checks()).toBe(PURCHASE_CHECKS_MS.length + 2);
});

it("does not promise credits for a payment that arrived and brought none", async () => {
  vi.useFakeTimers();
  purchase = { state: "confirming", paid: true };
  returned();
  await act(async () => { await vi.advanceTimersByTimeAsync(1); });
  expect(result().textContent).toContain("No credits have been added yet.");
  await act(async () => { await vi.advanceTimersByTimeAsync(600_000); });
  expect(result().textContent).toContain("You paid, but the credits have not been added.Do not pay again. If they are still missing tomorrow, contact support.");
});

it.each(["by hand", "by itself"])("moves the focus to the answer when a check %s takes the button away", async (how) => {
  vi.useFakeTimers();
  returned();
  await act(async () => { await vi.advanceTimersByTimeAsync(1); });
  const again = within(result()).getByRole("button", { name: "Check again" });
  again.focus();
  purchase = { state: "added", microcredits: 7 * M };
  await act(async () => { if (how === "by hand") fireEvent.click(again); await vi.advanceTimersByTimeAsync(how === "by hand" ? 1 : PURCHASE_CHECKS_MS[0]); });
  expect(result().textContent).toContain("Paid. 7 credits were added.");
  expect(document.activeElement).toBe(within(result()).getByRole("status"));
});

it("leaves the focus where the person put it when the answer arrives", async () => {
  vi.useFakeTimers();
  returned();
  await act(async () => { await vi.advanceTimersByTimeAsync(1); });
  const close = within(result()).getByRole("button", { name: "Close" });
  close.focus();
  purchase = { state: "added", microcredits: 7 * M };
  await act(async () => { await vi.advanceTimersByTimeAsync(PURCHASE_CHECKS_MS[0]); });
  expect(document.activeElement).toBe(close);
});

it("claims nothing when the purchase could not be read, keeps trying and keeps the button", async () => {
  vi.useFakeTimers();
  purchase = refused(504, "The payment provider did not answer. Try again in a moment.");
  returned();
  await act(async () => { await vi.advanceTimersByTimeAsync(1); });
  expect(result().textContent).toContain("This payment could not be checked.");
  expect(result().textContent).not.toMatch(/nothing was charged|no credits/i);
  const again = within(result()).getByRole("button", { name: "Check again" });
  again.focus();
  await act(async () => { await vi.advanceTimersByTimeAsync(PURCHASE_CHECKS_MS[0]); });
  expect(document.activeElement).toBe(again);
  purchase = { state: "added", microcredits: 7 * M };
  await act(async () => { await vi.advanceTimersByTimeAsync(PURCHASE_CHECKS_MS[1]); });
  expect(result().textContent).toContain("Paid. 7 credits were added.");
});

it("says that it could not check without a connection, and checks when it is back", async () => {
  onlineManager.setOnline(false);
  returned();
  await waitFor(() => expect(result().textContent).toContain("This payment could not be checked."));
  expect(checks()).toBe(0);
  purchase = { state: "added", microcredits: 7 * M };
  act(() => onlineManager.setOnline(true));
  await waitFor(() => expect(result().textContent).toContain("Paid. 7 credits were added."));
});

it("does not ask again about a purchase of another account", async () => {
  vi.useFakeTimers();
  purchase = refused(404, "Not found");
  returned();
  await act(async () => { await vi.advanceTimersByTimeAsync(600_000); });
  expect(result().textContent).toContain("This purchase was not found on this account.");
  expect(checks()).toBe(1);
});

it.each([["not_paid", "This purchase was not paid."], ["failed", "The payment did not go through."]])("offers a new choice for %s, only while credits are on sale", async (state, words) => {
  purchase = { state };
  returned();
  await waitFor(() => expect(result().textContent).toContain(words));
  fireEvent.click(await within(result()).findByRole("button", { name: "Choose credits again" }));
  expect(await screen.findByRole("dialog", { name: "Add credits" })).toBeTruthy();
  cleanup(); queryClient.removeQueries({ queryKey: ["/api/billing/credits/top-ups"] });
  offers = closedShop;
  returned();
  await waitFor(() => expect(result().textContent).toContain(words));
  expect(within(result()).getAllByRole("button").map((button) => button.textContent)).toEqual(["Close"]);
});

it("says that the payment page was left without asking the server, and closes for good", async () => {
  returned("cancelled");
  expect(result().textContent).toContain("If you did not pay there, nothing was charged and no credits were added.");
  expect(checks()).toBe(0);
  const length = window.history.length;
  fireEvent.click(within(result()).getByRole("button", { name: "Close" }));
  expect(screen.queryByTestId("purchase-result")).toBeNull();
  expect([window.location.pathname + window.location.search, window.history.length]).toEqual(["/settings", length]);
  expect(document.activeElement?.id).toBe("settings-plan");
});
