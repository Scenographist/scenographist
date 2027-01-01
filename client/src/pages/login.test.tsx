import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import App from "@/App";
import { queryClient } from "@/lib/queryClient";
import { SIGN_IN_ERRORS } from "@shared/sign-in-errors";

/** #844: synthetic addresses and tokens; no request leaves the test. */
let state: { recovery: string; google: string; x: string; user: unknown };
let answers: Record<string, () => Response>;
let sent: { url: string; body: any }[];

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

beforeEach(() => {
  state = { recovery: "available", google: "available", x: "available", user: null };
  sent = [];
  answers = {
    "/api/auth/password/forgot": () => json({ message: "ok" }, 202),
    "/api/auth/password/reset": () => json({ message: "Password changed" }),
    "/api/auth/login": () => json({ error: "Invalid email or password", correlationId: "c-1" }, 401),
  };
  vi.stubGlobal("matchMedia", (media: string) => ({
    matches: false, media, onchange: null, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent: () => false,
  }));
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (init?.method === "POST") sent.push({ url, body: JSON.parse(String(init.body)) });
    if (url === "/api/auth/user") return state.user ? json(state.user) : json({ message: "Not authenticated" }, 401);
    if (url === "/api/capabilities")
      return json({ capabilities: [{ id: "sign-in.recovery", state: state.recovery }, { id: "sign-in.google", state: state.google }, { id: "sign-in.x", state: state.x }] });
    return answers[url]?.() ?? json({}, 404);
  }));
});

afterEach(() => {
  cleanup();
  queryClient.clear();
  sessionStorage.clear();
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
});

const open = (path: string) => {
  window.history.replaceState(null, "", path);
  render(<App />);
};
const type = (id: string, value: string) => fireEvent.change(screen.getByTestId(id), { target: { value } });
const submit = (id: string) => fireEvent.submit(screen.getByTestId(id).closest("form")!);
const toRecovery = async () => {
  fireEvent.click(await screen.findByTestId("button-login-email"));
  type("input-email", "alice@example.com");
  fireEvent.click(screen.getByTestId("button-forgot-password"));
};

it("offers recovery from email sign-in, keeps the address, and never says whether the account exists", async () => {
  open("/login");
  await toRecovery();
  expect(((await screen.findByTestId("input-recovery-email")) as HTMLInputElement).value).toBe("alice@example.com");
  submit("button-send-recovery");
  expect((await screen.findByTestId("text-recovery-sent")).textContent).toContain("If alice@example.com has an account");
  expect(document.activeElement?.textContent).toBe("Check your email");
  expect(sent).toEqual([{ url: "/api/auth/password/forgot", body: { email: "alice@example.com" } }]);
  // Retry, then cancel back to email sign-in with the address still there.
  fireEvent.click(screen.getByTestId("button-recovery-again"));
  expect(screen.getByTestId("input-recovery-email")).toBeTruthy();
  fireEvent.click(screen.getByTestId("button-back-to-email"));
  expect((screen.getByTestId("input-email") as HTMLInputElement).value).toBe("alice@example.com");
});

it.each([
  ["/help", "Help", "/knowledge"],
  ["/help/visitor-reveal", "Plan the first reveal", "/knowledge/exhibition/visitor-reveal"],
  ["/help/change-one-size", "Change one size and check it", "/knowledge/examples/change-one-size"],
  ["/guides", "Help", "/knowledge"],
  ["/guides/crew-drawing", "Show the crew what changed", "/knowledge/exhibition/crew-drawing"],
  ["/guides/gone", "Help article not found", "/knowledge/exhibition/gone"],
  ["/knowledge/examples", "Help", "/knowledge"],
  ["/knowledge/examples/crew-drawing/", "Show the crew what changed", "/knowledge/exhibition/crew-drawing"],
])("opens %s without an account, and leaves no step in the history that Back could loop on", async (path, title, address) => {
  const steps = window.history.length;
  open(path);
  expect(await screen.findByRole("heading", { level: 1, name: title }, { timeout: 5000 })).toBeTruthy();
  expect(window.location.pathname).toBe(address);
  expect(window.history.length).toBe(steps);
});

it.each([
  ["/login?next=oauth", { next: "oauth" }],
  ["/login?next=checkout&tier=studio", { next: "checkout", tier: "studio" }],
  ["/login?next=page&path=%2Fstudio%2Fscene-1", { next: "page", path: "/studio/scene-1" }],
  ["/studio/scene-1", { next: "page", path: "/studio/scene-1" }],
  ["/dashboard?show=projects", { next: "page", path: "/projects" }],
])("sends the return destination of %s", async (path, returnTo) => {
  open(path);
  await toRecovery();
  await screen.findByTestId("input-recovery-email");
  submit("button-send-recovery");
  await screen.findByTestId("text-recovery-sent");
  expect(sent[0].body.returnTo).toEqual(returnTo);
});

it("does not send a destination outside the app", async () => {
  open("/login?next=page&path=%2F%2Fattacker.test");
  await toRecovery();
  await screen.findByTestId("input-recovery-email");
  submit("button-send-recovery");
  await screen.findByTestId("text-recovery-sent");
  expect(sent[0].body).toEqual({ email: "alice@example.com" });
});

it("says recovery is unavailable and names Google only when Google sign-in works", async () => {
  state.recovery = "unconfigured";
  open("/login");
  await toRecovery();
  expect((await screen.findByTestId("text-recovery-unavailable")).textContent).toContain("continue with Google");
  expect(screen.queryByTestId("button-send-recovery")).toBeNull();
  cleanup();
  queryClient.clear();
  state.google = "unconfigured";
  open("/login");
  await toRecovery();
  expect((await screen.findByTestId("text-recovery-unavailable")).textContent).not.toContain("Google");
});

it("shows a readable, focused error when sending fails, and recovers on retry", async () => {
  answers["/api/auth/password/forgot"] = () => json({ error: "Too many requests" }, 429);
  open("/login");
  await toRecovery();
  await screen.findByTestId("input-recovery-email");
  submit("button-send-recovery");
  expect((await screen.findByRole("alert")).textContent).toBe("Too many attempts. Wait a minute, then try again.");
  expect(document.activeElement).toBe(screen.getByTestId("input-recovery-email"));
  answers["/api/auth/password/forgot"] = () => json({}, 202);
  submit("button-send-recovery");
  await screen.findByTestId("text-recovery-sent");
});

it("takes the token out of the address bar, changes the password and returns to email sign-in", async () => {
  open("/login?next=checkout&tier=studio#reset=tok_1");
  await screen.findByText("Choose a new password");
  expect(window.location.href).not.toContain("tok_1");
  expect(window.location.search).toBe("?next=checkout&tier=studio");
  type("input-new-password", "a-new-passphrase");
  submit("button-set-password");
  expect((await screen.findByTestId("text-notice")).textContent).toContain("Sign in with your new password");
  expect(sent).toEqual([{ url: "/api/auth/password/reset", body: { token: "tok_1", password: "a-new-passphrase" } }]);
  expect(screen.getByTestId("text-plan-intent").textContent).toContain("Studio checkout");
});

it("opens the link in a signed-in browser, and signs that browser out when the password changes", async () => {
  state.user = { id: "u", email: "alice@example.com", subscriptionTier: "concept" };
  open("/login#reset=tok_2");
  await screen.findByText("Choose a new password");
  type("input-new-password", "a-new-passphrase");
  state.user = null;
  submit("button-set-password");
  await screen.findByTestId("text-notice");
  expect(screen.getByTestId("button-submit-email")).toBeTruthy();
});

it("offers a new link when this one is used or expired, and accepts one pasted into the same tab", async () => {
  answers["/api/auth/password/reset"] = () => json({ error: "This link has expired or was already used. Ask for a new one." }, 410);
  open("/login#reset=old");
  await screen.findByText("Choose a new password");
  type("input-new-password", "a-new-passphrase");
  submit("button-set-password");
  expect((await screen.findByRole("alert")).textContent).toContain("expired or was already used");
  expect(document.activeElement?.textContent).toBe("This link no longer works");
  fireEvent.click(screen.getByTestId("button-new-link"));
  await screen.findByTestId("input-recovery-email");
  window.location.hash = "#reset=fresh";
  window.dispatchEvent(new HashChangeEvent("hashchange"));
  await screen.findByText("Choose a new password");
  type("input-new-password", "a-new-passphrase");
  submit("button-set-password");
  await waitFor(() => expect(sent.at(-1)!.body.token).toBe("fresh"));
});

it("shows a failed sign-in as a sentence, not a status code and JSON", async () => {
  open("/login");
  fireEvent.click(await screen.findByTestId("button-login-email"));
  type("input-email", "alice@example.com");
  type("input-password", "wrong-password");
  submit("button-submit-email");
  expect((await screen.findByTestId("text-error")).textContent).toBe("Invalid email or password");
});

it.each(Object.entries(SIGN_IN_ERRORS))("says why sign-in came back with %s", async (code, message) => {
  open(`/login?error=${code}`);
  expect((await screen.findByRole("alert")).textContent).toBe(message);
  // Choosing email leaves it behind.
  fireEvent.click(screen.getByTestId("button-login-email"));
  expect(screen.queryByText(message)).toBeNull();
  fireEvent.click(screen.getByTestId("button-back"));
  expect(screen.queryByText(message)).toBeNull();
});

it.each(["", "?error=", "?error=toString", "?error=%3Cb%3Ehello"])("shows no message for /login%s", async (search) => {
  open(`/login${search}`);
  await screen.findByTestId("button-login-email");
  expect(screen.queryByTestId("text-provider-error")).toBeNull();
});

it("offers Google and X only where they are set up", async () => {
  state.google = "unconfigured";
  open("/login");
  expect(await screen.findByRole("button", { name: "Continue with X" })).toBeTruthy();
  await waitFor(() => expect(screen.queryByTestId("button-login-google")).toBeNull());
  cleanup();
  queryClient.clear();
  state.google = "available";
  state.x = "disabled";
  open("/login");
  expect(await screen.findByRole("button", { name: "Continue with Google" })).toBeTruthy();
  await waitFor(() => expect(screen.queryByTestId("button-login-x")).toBeNull());
  expect(screen.getByRole("button", { name: "Continue with Email" })).toBeTruthy();
});

it("keeps both buttons when it cannot read what is set up", async () => {
  const usual = globalThis.fetch;
  vi.stubGlobal("fetch", vi.fn((input: RequestInfo | URL, init?: RequestInit) => String(input) === "/api/capabilities" ? Promise.resolve(json({}, 503)) : usual(input, init)));
  open("/login");
  await waitFor(() => expect(screen.getByTestId("button-login-google").className).not.toContain("invisible"));
  expect(screen.getByTestId("button-login-x").className).not.toContain("invisible");
});
