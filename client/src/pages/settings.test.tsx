// Settings (#355): the signed-in identity, the storage reading and the app version, against synthetic users and fixture responses only.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { EXTRA_SCOPE_IDS } from "@shared/connector-scopes";
import { QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { queryClient } from "@/lib/queryClient";
import { accountDisplayName, accountInitials } from "@/lib/account-identity";
import { AccountIdentity } from "@/components/settings/account-identity";
import { FILES_LAST_PROJECT } from "@/components/settings/storage-usage";
import { measuredBytes } from "@/lib/file-totals";
import { displayNameFor } from "@/components/app-shell-nav";
import { formatBytes } from "@/lib/format-bytes";
import App from "@/App";
import { answerPaged } from "@/test/paged-answer";

globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;
Element.prototype.scrollIntoView ??= () => {};

const userA = { id: "user-synthetic-a", email: "ada@example.test", firstName: "Ada", lastName: "Fixture", subscriptionTier: "concept" };
const userB = { id: "user-synthetic-b", email: "bo@example.test", firstName: "Bo", lastName: null, subscriptionTier: "concept" };
const project = (id: string, title: string) => ({ id, userId: "u", title, category: "stage-design", chatType: "concept", status: "active", createdAt: "2026-12-01T00:00:00.000Z", updatedAt: "2026-12-01T00:00:00.000Z" });
const file = (n: number, size: unknown, projectId = "proj-a") => ({
  id: String(n).repeat(64).slice(0, 64), projectId, name: `fixture-${n}.pdf`, contentType: "application/pdf", size, createdAt: "2026-12-10T10:00:00.000Z", url: `/api/projects/${projectId}/files/${n}`,
});

type Handler = (path: string) => Response | Promise<Response> | undefined;
let calls: string[] = [];
function serve(user: object | null, handler: Handler = () => undefined) {
  calls = [];
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const url = new URL(String(input), "http://settings.test");
    calls.push(url.pathname);
    const answer = await handler(url.pathname);
    if (answer) return answer;
    if (url.pathname === "/api/auth/user") return user ? Response.json(user) : Response.json({ message: "Not authenticated" }, { status: 401 });
    if (url.pathname === "/api/stripe/products") return Response.json({ data: [] });
    return answerPaged(String(input), () => Response.json([]));
  }));
}
const open = () => {
  window.history.replaceState(null, "", "/settings");
  return render(<App />);
};
const storage = () => screen.findByTestId("settings-storage");
const fileCalls = () => calls.filter((c) => c.endsWith("/files"));

beforeEach(() => {
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: false, media: query, onchange: null, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent: () => false }));
});
afterEach(() => {
  cleanup();
  queryClient.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  window.localStorage.clear();
  window.history.replaceState(null, "", "/");
});

describe("account identity", () => {
  it("names the account with the sidebar's precedence: name, then email, then a neutral label", () => {
    const cases: [object, string, string][] = [
      [{ firstName: "Ada", lastName: "Fixture", email: "ada@example.test" }, "Ada Fixture", "AF"],
      [{ firstName: "Ada", lastName: null, email: "ada@example.test" }, "Ada", "A"],
      [{ firstName: null, lastName: "Fixture", email: null }, "Fixture", "F"],
      // Missing or whitespace-only names fall back to the email.
      [{ firstName: null, lastName: null, email: "ada@example.test" }, "ada@example.test", "A"],
      [{ firstName: "   ", lastName: "\t", email: " ada@example.test " }, "ada@example.test", "A"],
      [{ firstName: "  Ada  ", lastName: " ", email: null }, "Ada", "A"],
      // A privileged account arrives with no name or email: neutral, never a guest.
      [{ firstName: null, lastName: null, email: null }, "Your account", "?"],
      [{ firstName: " ", lastName: "", email: "  " }, "Your account", "?"],
    ];
    for (const [user, name, initials] of cases) {
      expect(accountDisplayName(user)).toBe(name);
      expect(displayNameFor(user)).toBe(name); // the sidebar and More
      expect(accountInitials(user)).toBe(initials);
    }
  });

  it("shows the signed-in account in Settings, not a sample guest", async () => {
    serve(userA);
    open();
    const identity = await screen.findByTestId("settings-account-identity");
    expect(within(identity).getByTestId("settings-account-name").textContent).toBe("Ada Fixture");
    expect(within(identity).getByTestId("settings-account-email").textContent).toBe("ada@example.test");
    expect(identity.textContent).toContain("AF");
    expect(document.body.textContent).not.toMatch(/Guest User|guest@scenographist\.app/);
  });

  it("uses the email, then the neutral label, when the profile has no name", async () => {
    serve({ ...userA, firstName: "  ", lastName: null });
    open();
    expect((await screen.findByTestId("settings-account-name")).textContent).toBe("ada@example.test");
    cleanup();
    queryClient.clear();
    serve({ ...userA, firstName: null, lastName: null, email: null });
    open();
    expect((await screen.findByTestId("settings-account-name")).textContent).toBe("Your account");
    expect(screen.queryByTestId("settings-account-email")).toBeNull();
  });

  it("follows an account change at once, leaving nothing of the previous account", async () => {
    serve(userA);
    open();
    // More › Account (#149, formerly the sidebar) and Settings name the same account.
    await screen.findByTestId("settings-account-name");
    fireEvent.click(screen.getByTestId("button-more"));
    expect((await screen.findAllByText("Ada Fixture")).map((el) => el.dataset.testid).sort()).toEqual(["more-account-name", "settings-account-name"]);
    act(() => void queryClient.setQueryData(["/api/auth/user"], userB));
    await waitFor(() => expect(screen.getAllByText("Bo")).toHaveLength(2));
    expect((await screen.findByTestId("settings-account-name")).textContent).toBe("Bo");
    expect(document.body.textContent).not.toContain("Ada Fixture");
    expect(document.body.textContent).not.toContain("ada@example.test");
  });

  it("says loading or unavailable when there is no profile, never guest", async () => {
    serve(userA);
    const wrap = (ui: React.ReactNode) => <QueryClientProvider client={queryClient}>{ui}</QueryClientProvider>;
    const { rerender } = render(wrap(<AccountIdentity user={undefined} isLoading />));
    expect(screen.getByTestId("settings-account-loading").getAttribute("role")).toBe("status");
    rerender(wrap(<AccountIdentity user={undefined} isLoading={false} />));
    const unavailable = screen.getByTestId("settings-account-unavailable");
    expect(unavailable.textContent).toContain("could not be loaded");
    fireEvent.click(within(unavailable).getByRole("button", { name: "Try again" }));
    expect(document.body.textContent).not.toMatch(/Guest/);
  });
});

describe("storage usage", () => {
  const projects = [project("proj-a", "Gala stage"), project("proj-b", "Foyer")];

  it("shows the project file total Files shows, with its scope, and no invented limit or bar", async () => {
    serve(userA, (path) => path === "/api/projects" ? Response.json(projects) : path === "/api/projects/proj-a/files" ? Response.json([file(1, 1_048_576), file(2, 524_288)]) : undefined);
    open();
    const card = await storage();
    await waitFor(() => expect(within(card).getByTestId("settings-storage-reading").textContent).toBe("Gala stage: 2 files · 1.5 MB"));
    // Same rounding as Files.
    expect(formatBytes(1_572_864)).toBe("1.5 MB");
    expect(within(card).getByTestId("settings-storage-scope").textContent).toContain("A total for your whole account and a storage limit are not measured yet");
    expect(card.querySelector('[role="progressbar"]')).toBeNull();
    expect(card.textContent).not.toMatch(/ of |%|296\.55|1\.07 GB/);
    expect(within(card).getByRole("link", { name: "Open Files" }).getAttribute("href")).toBe("/files?project=proj-a");
  });

  it("reads the project Files last showed, and an empty project as a measured zero", async () => {
    window.localStorage.setItem(FILES_LAST_PROJECT, "proj-b");
    serve(userA, (path) => path === "/api/projects" ? Response.json(projects) : undefined);
    open();
    const card = await storage();
    await waitFor(() => expect(within(card).getByTestId("settings-storage-reading").textContent).toBe("Foyer: 0 files · 0 B"));
    expect(fileCalls()).toEqual(["/api/projects/proj-b/files"]);
  });

  it("with no projects says there is nothing to count, without a figure", async () => {
    serve(userA, (path) => path === "/api/projects" ? Response.json([]) : undefined);
    open();
    const card = await storage();
    await waitFor(() => expect(card.textContent).toContain("No projects yet"));
    expect(within(card).queryByTestId("settings-storage-reading")).toBeNull();
    expect(fileCalls()).toEqual([]);
  });

  it("an unreadable reading says so with Try again, then recovers; malformed sizes give no total", async () => {
    let attempt = 0;
    serve(userA, (path) => {
      if (path === "/api/projects") return Response.json(projects);
      if (path === "/api/projects/proj-a/files") return ++attempt === 1 ? Response.json({ message: "boom" }, { status: 503 }) : Response.json([file(1, 2048)]);
    });
    open();
    const card = await storage();
    fireEvent.click(await within(card).findByRole("button", { name: "Try again" }));
    await waitFor(() => expect(within(card).getByTestId("settings-storage-reading").textContent).toBe("Gala stage: 1 file · 2.0 KB"));
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, -1, "12", null, 1.5, Number.MAX_SAFE_INTEGER + 1]) expect(measuredBytes([file(1, 10), file(2, bad)])).toBeNull();
    expect(measuredBytes([file(1, Number.MAX_SAFE_INTEGER), file(2, 1)])).toBeNull();
    expect(measuredBytes([])).toBe(0);
  });

  it("does not show a figure from malformed file sizes", async () => {
    serve(userA, (path) => path === "/api/projects" ? Response.json(projects) : path === "/api/projects/proj-a/files" ? Response.json([file(1, 100), file(2, "lots")]) : undefined);
    open();
    const card = await storage();
    await waitFor(() => expect(card.textContent).toContain("could not be totalled"));
    expect(card.textContent).not.toMatch(/NaN|\d+(\.\d)? (B|KB|MB)/);
  });

  it("reads usage once while going between sections", async () => {
    serve(userA, (path) => path === "/api/projects" ? Response.json(projects) : path === "/api/projects/proj-a/files" ? Response.json([file(1, 10)]) : undefined);
    open();
    await waitFor(async () => expect(within(await storage()).getByTestId("settings-storage-reading")).toBeTruthy());
    const nav = screen.getByRole("navigation", { name: "Settings sections" });
    for (const button of within(nav).getAllByRole("button")) fireEvent.click(button);
    expect(within(await storage()).getByTestId("settings-storage-reading").textContent).toBe("Gala stage: 1 file · 10 B");
    expect(fileCalls()).toEqual(["/api/projects/proj-a/files"]);
  });

  it("a late reading for the previous account's project never replaces the new account's", async () => {
    let late!: (r: Response) => void;
    serve(userA, (path) => {
      if (path === "/api/projects") return Response.json(projects);
      if (path === "/api/projects/proj-a/files") return new Promise<Response>((resolve) => { late = resolve; });
      if (path === "/api/projects/proj-c/files") return Response.json([file(3, 4096, "proj-c")]);
    });
    open();
    await waitFor(() => expect(fileCalls()).toEqual(["/api/projects/proj-a/files"]));
    // Another synthetic account takes over the tab with its own projects.
    act(() => {
      queryClient.setQueryData(["/api/auth/user"], userB);
      queryClient.setQueryData(["/api/projects"], [project("proj-c", "Bo's set")]);
    });
    await waitFor(async () => expect(within(await storage()).getByTestId("settings-storage-reading").textContent).toBe("Bo's set: 1 file · 4.0 KB"));
    await act(async () => late(Response.json([file(1, 999_999_999)])));
    expect(within(await storage()).getByTestId("settings-storage-reading").textContent).toBe("Bo's set: 1 file · 4.0 KB");
    expect(document.body.textContent).not.toContain("Gala stage");
  });

  it("never paints the old sample figures, even before any answer arrives", async () => {
    serve(userA, (path) => (path === "/api/projects" ? new Promise<Response>(() => {}) : undefined));
    open();
    const card = await storage();
    expect(card.textContent).toContain("Checking your projects");
    expect(document.body.textContent).not.toMatch(/296\.55|1\.07 GB|Guest User/);
  });
});

it('labels cached storage, warns after failed refresh and recovers the actual scoped reading',async()=>{
  let fail=false,bytes=1024;
  serve(userA,path=>path==='/api/projects'?Response.json([project('proj-a','Gala stage')]):path==='/api/projects/proj-a/files'?(fail?Response.json({error:'unavailable'},{status:503}):Response.json([file(1,bytes)])):undefined);
  open();const card=await storage();
  await within(card).findByTestId('settings-storage-reading');
  expect(within(card).getByTestId('settings-storage-freshness').textContent).toContain('cached at');
  fail=true;fireEvent.click(within(card).getByRole('button',{name:'Refresh storage'}));
  await within(card).findByRole('alert');expect(within(card).getByTestId('settings-storage-reading').textContent).toContain('1.0 KB');
  expect(card.textContent).toContain('may be out of date');
  fail=false;bytes=2048;fireEvent.click(within(card).getByRole('button',{name:'Refresh storage'}));
  await waitFor(()=>expect(within(card).getByTestId('settings-storage-reading').textContent).toContain('2.0 KB'));
  expect(within(card).queryByRole('alert')).toBeNull();
});

// Settings is a page: every section is on it, and each one can be reached by name.
it("shows all sections at once and brings one to the keyboard from the list and from Commands", async () => {
  serve(userA);
  open();
  expect(await screen.findByRole("heading", { level: 1, name: "Settings" })).toBeTruthy();
  expect(screen.queryByRole("dialog")).toBeNull();
  const names = ["Plan and tokens", "Connections", "Preferences", "Files and data", "App version"];
  const nav = screen.getByRole("navigation", { name: "Settings sections" });
  expect(within(nav).getAllByRole("button").map((b) => b.textContent)).toEqual(names);
  for (const name of names) {
    const section = screen.getByRole("region", { name });
    fireEvent.click(within(nav).getByRole("button", { name }));
    expect(document.activeElement).toBe(within(section).getByRole("heading", { level: 2, name }));
  }
  fireEvent.click(screen.getByRole("button", { name: /^Open commands/ }));
  // The older names still find their section.
  for (const old of [/account/, /appearance/, /data controls/]) expect(screen.getByRole("option", { name: new RegExp(`^Settings: .*${old.source}`) })).toBeTruthy();
  fireEvent.click(screen.getByRole("option", { name: /^Settings: Connections/ }));
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("heading", { level: 2, name: "Connections" })));
});

it("signs out from the page, and says so when it could not", async () => {
  let ok = false;
  serve(userA, (path) => path === "/api/logout" ? new Response("{}", { status: ok ? 200 : 503 }) : undefined);
  open();
  await screen.findByTestId("settings-account-name");
  fireEvent.click(screen.getByTestId("button-settings-signout"));
  expect(await screen.findByText("Could not sign out")).toBeTruthy();
  expect(screen.getByTestId("settings-account-name").textContent).toBe("Ada Fixture");
  ok = true;
  fireEvent.click(screen.getByTestId("button-settings-signout"));
  await waitFor(() => expect(calls.filter((c) => c === "/api/logout")).toHaveLength(2));
});

// Nothing in Settings may look as if it works or saves when it does not.
it("has no control without an effect: real destinations are links, the rest is said in words", async () => {
  serve(userA, (path) => (path === "/api/projects" ? Response.json([]) : undefined));
  localStorage.setItem("language", "fr"); // an earlier version stored a choice nothing read
  open();
  const page = await screen.findByTestId("settings-page");
  expect(within(page).getByTestId("settings-language").textContent).toContain("English is the only language");
  expect(localStorage.getItem("language")).toBeNull();
  expect(page.textContent).not.toMatch(/Birth Year/i);
  expect(within(page).queryByTestId("button-manage-account")).toBeNull();

  // The only switches are the token form's permissions.
  expect(within(page).getAllByRole("switch").map((el) => el.dataset.testid)).toEqual(["switch-token-allow-spending", ...EXTRA_SCOPE_IDS.map((id) => `switch-token-scope-${id.replace(":", "-")}`)]);
  expect(page.textContent).not.toMatch(/Density|Starry|Code Blocks|Previews/i);
  // Reset still does something: it puts the theme back.
  fireEvent.click(screen.getByTestId("button-theme-light"));
  expect(document.documentElement.classList.contains("dark")).toBe(false);
  fireEvent.click(screen.getByTestId("button-reset-customization"));
  expect(document.documentElement.classList.contains("dark")).toBe(true);

  // Connections holds the working link and the way to the full list, and promises no program.
  const connections = screen.getByRole("region", { name: "Connections" });
  expect(within(connections).getByTestId("api-tokens-panel")).toBeTruthy();
  expect(within(connections).getByTestId("link-apps").getAttribute("href")).toBe("/apps");
  expect(connections.textContent).not.toMatch(/Google Drive|Photoshop/);
  expect(page.textContent).not.toMatch(/receipt|renews|caption/i);

  expect(screen.getByTestId("link-manage-files").getAttribute("href")).toBe("/files");
  expect(screen.getByTestId("link-manage-links").getAttribute("href")).toBe("/dashboard");
  expect(screen.getByTestId("link-manage-conversations").getAttribute("href")).toBe("/dashboard?show=projects");
  expect(page.textContent).toContain("Deleting your account is not available in the app yet");
  expect(page.textContent).toContain("Exporting your whole account is not available in the app yet");
  expect(within(page).queryByRole("button", { name: /Delete|Export|Clear/ })).toBeNull();
  expect(page.textContent).not.toMatch(/30 days\.$|cannot be undone|permanently removed/);
  expect(screen.getByTestId("link-plans").getAttribute("href")).toBe("/settings/plans");
  fireEvent.click(screen.getByTestId("link-manage-files"));
  await waitFor(() => expect(window.location.pathname).toBe("/files"));
});

describe("credits held by an unknown outcome (#547)", () => {
  const credits = (count: number) => serve(userA, (path) => path === "/api/billing/credits"
    ? Response.json({ status: "funded", unit: "microcredits", available: 1, reserved: 3000000, spent: 0, held: { count, items: [] } }) : undefined);
  it.each([[1, "1 request did not finish."], [2, "2 requests did not finish."]])("says so for %i", async (count, text) => {
    credits(count);
    open();
    expect((await screen.findByTestId("text-held-credits")).textContent).toContain(text);
  });
  it("says nothing when none are held", async () => {
    credits(0);
    open();
    await screen.findByText("Reserved");
    expect(screen.queryByTestId("text-held-credits")).toBeNull();
  });
});
