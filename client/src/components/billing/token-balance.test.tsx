// The balance, what it is made of and its history (#1078), against synthetic accounts and amounts only.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { onlineManager, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import { CREDIT_LOTS_LISTED, type CreditChange, type CreditLot, type FundedCredits } from "@shared/credit-account";
import { TokenBalance } from "@/components/billing/token-balance";
import { creditAmount, creditSummary } from "@/lib/credits";
import { queryClient } from "@/lib/queryClient";

const M = 1_000_000;
const ends = "2099-01-14T10:00:00.000Z", later = "2099-02-14T10:00:00.000Z";
const unfunded = { status: "unfunded", unit: "microcredits", available: null, reserved: null, spent: null };
const funded = (extra: Partial<FundedCredits> = {}): FundedCredits =>
  ({ status: "funded", unit: "microcredits", available: 0, reserved: 0, spent: 0, debt: 0, frozen: false, lots: [], held: { count: 0 }, ...extra });
const lot = (origin: string, remaining: number, expiresAt: string | null = null): CreditLot => ({ origin, remaining, expiresAt });
const change = (id: number, extra: Partial<CreditChange> = {}): CreditChange =>
  ({ id, kind: "settlement", microcredits: -M, at: "2026-12-20T10:00:00.000Z", jobId: null, expiresAt: null, ...extra });

const user = (id: string) => ({ id, email: `${id}@example.test`, subscriptionTier: "concept" });
let asked: string[] = [];
type Answer = object | number | Promise<Response>;
function show(answers: { balance: () => Answer; history?: (before: string | null) => Answer }) {
  asked = [];
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const url = new URL(String(input), "http://credits.test");
    asked.push(url.pathname + url.search);
    const answer = url.pathname.endsWith("/history") ? answers.history!(url.searchParams.get("before")) : answers.balance();
    if (typeof answer === "number") return new Response("{}", { status: answer });
    return answer instanceof Promise ? answer : Response.json(answer);
  }));
  queryClient.setQueryData(["/api/auth/user"], user("ada"));
  render(<QueryClientProvider client={queryClient}><TokenBalance /></QueryClientProvider>);
}
const card = () => screen.getByTestId("credit-balance");
const figures = async () => (await screen.findByTestId("credit-figures")).textContent;
const again = () => fireEvent.click(screen.getByRole("button", { name: "Check balance again" }));
const openHistory = async () => fireEvent.click(await screen.findByRole("button", { name: "Show credit history" }));

afterEach(() => {
  cleanup();
  queryClient.clear();
  onlineManager.setOnline(true);
  vi.unstubAllGlobals();
});

it("shows every amount to the last microcredit", () => {
  expect([0, 1, 1_240_500_000, 499_999_999, 9_007_199_254_740_991, -20 * M, -1].map(creditAmount))
    .toEqual(["0", "0.000001", "1240.5", "499.999999", "9007199254.740991", "−20", "−0.000001"]);
});

it("says that an account was never funded, without a figure or a history", async () => {
  show({ balance: () => unfunded });
  await screen.findByText(/^No credit balance is funded for this workspace/);
  expect(screen.queryByTestId("credit-figures")).toBeNull();
  expect(screen.queryByRole("button", { name: /credit history/ })).toBeNull();
});

it.each<[string, Partial<FundedCredits>, string, string | null, RegExp, string]>([
  ["zero", { spent: 5 * M }, "Available0Reserved0Spent5", "credit-none", /No credits are left/, "Credits 0"],
  ["all reserved", { reserved: 3 * M, lots: [lot("top_up", 3 * M)] }, "Available0Reserved3Spent0", "credit-none", /Every credit left is reserved/, "Credits 0 · 3 reserved"],
  ["held", { available: M, reserved: 2 * M, held: { count: 2 } }, "Available1Reserved2Spent0", "text-held-credits", /2 requests did not finish.*go back by themselves after 7 days/, "Credits 1 · 2 requests held for checking"],
  ["debt", { debt: 1_500_000 }, "Available0Reserved0Spent0Owed1.5", "credit-debt", /New credits cover what is owed first/, "Credits 0 · 1.5 owed"],
  ["disputed", { available: 8 * M, frozen: true }, "Available8Reserved0Spent0", "credit-disputed", /disputed. New paid work is paused/, "Credits 8 · payment disputed"],
])("names the case: %s", async (_name, state, shown, testId, words, more) => {
  show({ balance: () => funded(state) });
  expect(await figures()).toBe(shown);
  expect(screen.getByTestId(testId!).textContent).toMatch(words);
  for (const other of ["credit-none", "text-held-credits", "credit-debt", "credit-disputed"].filter((id) => id !== testId)) expect(screen.queryByTestId(other)).toBeNull();
  expect(creditSummary(funded(state))).toBe(more);
});

it("never shows a failed, unknown or offline read as zero, and recovers with the keyboard on the same button", async () => {
  let balance: Answer = 503;
  show({ balance: () => balance });
  await screen.findByText("The credit balance could not be loaded, so no figure is shown.");
  expect(card().textContent).not.toMatch(/\d/);
  balance = []; // an answer that is not a balance
  again();
  await waitFor(() => expect(asked).toHaveLength(2));
  await screen.findByText("The credit balance could not be loaded, so no figure is shown.");
  balance = funded({ available: 2 * M });
  const button = screen.getByRole("button", { name: "Check balance again" });
  button.focus();
  again();
  expect(await figures()).toBe("Available2Reserved0Spent0");
  expect(document.activeElement).toBe(button);
  // Later failures keep the last figures and say when they are from.
  balance = 503;
  again();
  await screen.findByText(/^The balance could not be refreshed. These figures are from/);
  expect(await figures()).toBe("Available2Reserved0Spent0");
});

it("offline, says the balance is not known instead of waiting", async () => {
  onlineManager.setOnline(false);
  show({ balance: () => funded() });
  await screen.findByText("The credit balance could not be loaded, so no figure is shown.");
  act(() => onlineManager.setOnline(true));
  expect(await figures()).toBe("Available0Reserved0Spent0");
});

it("never shows the previous account's balance or history after a switch", async () => {
  let answer!: (r: Response) => void;
  let balance: Answer = funded({ available: 77 * M });
  let history: Answer = { unit: "microcredits", items: [change(1, { microcredits: -77 * M })], nextBefore: null };
  show({ balance: () => balance, history: () => history });
  await openHistory();
  await screen.findByText("−77");
  balance = new Promise<Response>((done) => { answer = done; });
  history = new Promise<Response>(() => {});
  act(() => void queryClient.setQueryData(["/api/auth/user"], user("bo")));
  await screen.findByText("Loading balance…");
  expect(card().textContent).not.toContain("77");
  answer(Response.json(funded({ available: 4 * M })));
  expect(await figures()).toBe("Available4Reserved0Spent0");
  expect(card().textContent).not.toContain("77");
});

const orderOf = () => screen.queryByTestId("credit-order")?.textContent ?? null;
it("adds up what is left by origin with the real expiry dates, and derives what is used first", async () => {
  show({ balance: () => funded({ available: 411_999_999, reserved: M, lots: [lot("monthly_grant", 311_999_999, ends), lot("top_up", 60 * M), lot("top_up", 41 * M)] }) });
  const [monthly, bought, ...rest] = within(await screen.findByTestId("credit-lots")).getAllByRole("listitem");
  expect(rest).toEqual([]);
  expect(monthly.textContent).toMatch(/^Monthly: 311.999999Expires .*2099/);
  expect(monthly.querySelector("time")!.dateTime).toBe(ends);
  expect(bought.textContent).toBe("Bought: 101No expiry date");
  expect(orderOf()).toBe("Monthly credits are used first, then bought credits.");
  expect(card().textContent).toContain("include reserved credits");
  expect(screen.queryByTestId("credit-lots-cut")).toBeNull();
});

it.each<[string, CreditLot[], string | null]>([
  ["bought credits that end sooner go first", [lot("top_up", M, ends), lot("monthly_grant", M, later)], "Bought credits are used first, then monthly credits."],
  ["mixed origins get the ledger's own rule", [lot("top_up", M, ends), lot("monthly_grant", M, later), lot("top_up", M)], "Credits that expire first are used first, then the oldest."],
  ["one amount has no order", [lot("top_up", M)], null],
])("%s", async (_name, lots, sentence) => {
  show({ balance: () => funded({ available: lots.length * M, lots }) });
  await screen.findByTestId("credit-lots");
  expect(orderOf()).toBe(sentence);
});

it("explains credits that are past their expiry but still listed", async () => {
  show({ balance: () => funded({ reserved: M, lots: [lot("monthly_grant", M, "2026-01-01T00:00:00.000Z")] }) });
  expect((await screen.findByTestId("credit-lots")).textContent).toMatch(/Expired .*2026.*Kept for requests that started before then/);
});

it.each<[string, CreditLot[]]>([["nothing", []], ["less than is reserved", [lot("top_up", 3 * M)]]])("says so when a refund took reserved credits back and left %s", async (_name, lots) => {
  show({ balance: () => funded({ reserved: 10 * M, lots }) });
  expect((await screen.findByTestId("credit-none")).textContent).toBe("More credits are reserved than are left, because credits were taken back. Manual scene editing is available.");
  expect(card().textContent).not.toMatch(/Every credit left|include reserved/);
});

it("says when the list of amounts is cut off, and then claims no order between origins", async () => {
  const lots = [lot("monthly_grant", M, ends), ...Array.from({ length: CREDIT_LOTS_LISTED - 1 }, () => lot("top_up", M))];
  show({ balance: () => funded({ available: 500 * M, lots }) });
  expect((await screen.findByTestId("credit-lots-cut")).textContent).toContain("There may be more");
  expect(orderOf()).toBe("Credits that expire first are used first, then the oldest.");
});

it("reads the history when it is opened, a page at a time, and says what is missing", async () => {
  let olderFails = true;
  const first = [
    change(60, { kind: "monthly_grant", microcredits: 500 * M, expiresAt: ends }), change(59, { microcredits: -20_000_001 }), change(58, { kind: "release", microcredits: 0 }),
    change(57, { kind: "adjustment", microcredits: M }), change(56, { kind: "adjustment", microcredits: -M }), change(55, { kind: "something_new", microcredits: M }),
    change(54, { kind: "opening", microcredits: 7 * M }),
  ];
  show({
    balance: () => funded({ available: M }),
    history: (before) => before === null ? { unit: "microcredits", items: first, nextBefore: 54 }
      : olderFails ? 503 : { unit: "microcredits", items: [change(53, { kind: "top_up", microcredits: 100 * M })], nextBefore: null },
  });
  await figures();
  expect(asked.some((url) => url.includes("history"))).toBe(false);
  await openHistory();
  const table = await screen.findByRole("table", { name: "Credit history, newest first" });
  const rows = () => within(table).getAllByRole("row").slice(1).map((r) => Array.from((r as HTMLTableRowElement).cells).slice(1).map((c) => c.textContent));
  expect(rows()[0]).toEqual([expect.stringMatching(/^Monthly creditsExpiry date .*2099/), "+500"]);
  expect(rows().slice(1)).toEqual([["Charged for a request", "−20.000001"], ["Request ended without a charge", "0"],
    ["Added by an admin", "+1"], ["Taken back by an admin", "−1"], ["Other change", "+1"],
    // Everything received by then: what was already spent has its own rows.
    ["Credits received before this history began", "+7"]]);
  expect(screen.getByTestId("credit-history-extent").textContent).toBe("The newest 7 changes are shown. There are older ones.");
  fireEvent.click(screen.getByRole("button", { name: "Show older changes" }));
  await screen.findByText("Older changes could not be loaded.");
  expect(rows()).toHaveLength(7);
  olderFails = false;
  fireEvent.click(screen.getByRole("button", { name: "Show older changes" }));
  await waitFor(() => expect(rows()).toHaveLength(8));
  expect(asked.at(-1)).toBe("/api/billing/credits/history?before=54");
  // The button is gone, so the keyboard is on the first row it brought.
  expect(screen.queryByRole("button", { name: "Show older changes" })).toBeNull();
  expect(document.activeElement!.textContent).toContain("Bought credits+100");
  expect(screen.getByTestId("credit-history-extent").textContent).toBe("All changes are shown.");
});

it("keeps loading older changes when the balance is checked again meanwhile", async () => {
  let answer!: (r: Response) => void;
  show({
    balance: () => funded({ available: M }),
    history: (before) => before ? new Promise<Response>((done) => { answer = done; }) : { unit: "microcredits", items: [change(9), change(8)], nextBefore: 8 },
  });
  await openHistory();
  fireEvent.click(await screen.findByRole("button", { name: "Show older changes" }));
  await screen.findByRole("button", { name: "Loading older changes…" });
  again();
  await waitFor(() => expect(asked.filter((url) => !url.includes("history"))).toHaveLength(2));
  await act(async () => answer(Response.json({ unit: "microcredits", items: [change(7)], nextBefore: null })));
  await screen.findByText("All changes are shown.");
  expect(screen.getAllByText("Charged for a request")).toHaveLength(3);
});

it("says when the history could not be read, and reads it again on request", async () => {
  let history: Answer = 503;
  show({ balance: () => funded({ available: M }), history: () => history });
  await openHistory();
  await screen.findByText("The credit history could not be loaded.");
  history = { unit: "microcredits", items: [change(1)], nextBefore: null };
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await screen.findByText("Charged for a request");
  // A new check of the balance also reads the history again.
  history = { unit: "microcredits", items: [change(2, { kind: "expiry" }), change(1)], nextBefore: null };
  again();
  await screen.findByText("Expired");
});
