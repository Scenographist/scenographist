// Settings → Account and Data Controls (#355): the signed-in identity and the
// storage reading, against synthetic users and fixture responses only.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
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
    return Response.json([]);
  }));
}
const open = () => {
  window.history.replaceState(null, "", "/settings");
  return render(<App />);
};
const dataTab = async () => fireEvent.click(await screen.findByTestId("tab-data"));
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
    await dataTab();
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
    await dataTab();
    const card = await storage();
    await waitFor(() => expect(within(card).getByTestId("settings-storage-reading").textContent).toBe("Foyer: 0 files · 0 B"));
    expect(fileCalls()).toEqual(["/api/projects/proj-b/files"]);
  });

  it("with no projects says there is nothing to count, without a figure", async () => {
    serve(userA, (path) => path === "/api/projects" ? Response.json([]) : undefined);
    open();
    await dataTab();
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
    await dataTab();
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
    await dataTab();
    const card = await storage();
    await waitFor(() => expect(card.textContent).toContain("could not be totalled"));
    expect(card.textContent).not.toMatch(/NaN|\d+(\.\d)? (B|KB|MB)/);
  });

  it("reads usage once while switching sections", async () => {
    serve(userA, (path) => path === "/api/projects" ? Response.json(projects) : path === "/api/projects/proj-a/files" ? Response.json([file(1, 10)]) : undefined);
    open();
    await dataTab();
    await waitFor(async () => expect(within(await storage()).getByTestId("settings-storage-reading")).toBeTruthy());
    for (const id of ["tab-account", "tab-behavior", "tab-data", "tab-appearance", "tab-data"]) fireEvent.click(screen.getByTestId(id));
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
    await dataTab();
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
    await dataTab();
    const card = await storage();
    expect(card.textContent).toContain("Checking your projects");
    expect(document.body.textContent).not.toMatch(/296\.55|1\.07 GB|Guest User/);
  });
});

it('labels cached storage, warns after failed refresh and recovers the actual scoped reading',async()=>{
  let fail=false,bytes=1024;
  serve(userA,path=>path==='/api/projects'?Response.json([project('proj-a','Gala stage')]):path==='/api/projects/proj-a/files'?(fail?Response.json({error:'unavailable'},{status:503}):Response.json([file(1,bytes)])):undefined);
  open();await dataTab();const card=await storage();
  await within(card).findByTestId('settings-storage-reading');
  expect(within(card).getByTestId('settings-storage-freshness').textContent).toContain('cached at');
  fail=true;fireEvent.click(within(card).getByRole('button',{name:'Refresh storage'}));
  await within(card).findByRole('alert');expect(within(card).getByTestId('settings-storage-reading').textContent).toContain('1.0 KB');
  expect(card.textContent).toContain('may be out of date');
  fail=false;bytes=2048;fireEvent.click(within(card).getByRole('button',{name:'Refresh storage'}));
  await waitFor(()=>expect(within(card).getByTestId('settings-storage-reading').textContent).toContain('2.0 KB'));
  expect(within(card).queryByRole('alert')).toBeNull();
});

// #154: on phones the sections sit behind a labelled Section chooser.
it("names the current section in the chooser, collapses on choice and on Esc, and keeps the dialog open", async () => {
  serve(userA);
  open();
  const chooser = await screen.findByTestId("settings-section-chooser");
  const nav = screen.getByRole("navigation", { name: "Settings sections", hidden: true });
  expect(chooser.textContent).toContain("Section");
  expect(chooser.textContent).toContain("Account");
  expect(chooser.textContent).toContain("1 of 4");
  expect(chooser.getAttribute("aria-controls")).toBe(nav.id);
  expect(chooser.getAttribute("aria-expanded")).toBe("false");
  expect(nav.className).toMatch(/(^| )hidden( |$)/);
  fireEvent.click(chooser);
  expect(chooser.getAttribute("aria-expanded")).toBe("true");
  expect(nav.className).not.toMatch(/(^| )hidden( |$)/);
  fireEvent.click(screen.getByTestId("tab-data"));
  expect(screen.getByTestId("tab-data").getAttribute("aria-current")).toBe("page");
  expect(chooser.getAttribute("aria-expanded")).toBe("false");
  expect(chooser.textContent).toContain("Data Controls");
  expect(chooser.textContent).toContain("4 of 4");
  expect(document.activeElement).toBe(chooser);
  // Esc closes the chooser first and returns focus to it; the dialog stays.
  fireEvent.click(chooser);
  fireEvent.keyDown(document.activeElement!, { key: "Escape" });
  expect(chooser.getAttribute("aria-expanded")).toBe("false");
  expect(document.activeElement).toBe(chooser);
  expect(screen.getByTestId("settings-modal")).toBeTruthy();
});

// Nothing in Settings may look as if it works or saves when it does not.
it("has no control without an effect: real destinations are links, the rest is said in words", async () => {
  serve(userA, (path) => (path === "/api/projects" ? Response.json([]) : undefined));
  localStorage.setItem("language", "fr"); // an earlier version stored a choice nothing read
  open();
  const modal = await screen.findByTestId("settings-modal");
  expect(within(modal).getByTestId("settings-language").textContent).toContain("English is the only language");
  expect(localStorage.getItem("language")).toBeNull();
  expect(modal.textContent).not.toMatch(/Birth Year/i);
  expect(within(modal).queryByTestId("button-manage-account")).toBeNull();

  fireEvent.click(screen.getByTestId("tab-appearance"));
  expect(within(modal).queryAllByRole("switch")).toEqual([]);
  expect(modal.textContent).not.toMatch(/Density|Starry|Code Blocks|Previews/i);
  // Reset still does something: it puts the theme back.
  fireEvent.click(screen.getByTestId("button-theme-light"));
  expect(document.documentElement.classList.contains("dark")).toBe(false);
  fireEvent.click(screen.getByTestId("button-reset-customization"));
  expect(document.documentElement.classList.contains("dark")).toBe(true);

  fireEvent.click(screen.getByTestId("tab-behavior"));
  expect(within(screen.getByTestId("settings-behavior")).queryAllByRole("switch")).toEqual([]);
  expect(within(screen.getByTestId("settings-behavior")).queryAllByRole("button")).toEqual([]);

  fireEvent.click(screen.getByTestId("tab-data"));
  expect(screen.getByTestId("link-manage-files").getAttribute("href")).toBe("/files");
  expect(screen.getByTestId("link-manage-links").getAttribute("href")).toBe("/dashboard");
  expect(screen.getByTestId("link-manage-conversations").getAttribute("href")).toBe("/projects");
  expect(modal.textContent).toContain("Deleting your account is not available in the app yet");
  expect(modal.textContent).toContain("Exporting your whole account is not available in the app yet");
  expect(within(modal).queryByRole("button", { name: /Delete|Export|Clear/ })).toBeNull();
  expect(modal.textContent).not.toMatch(/30 days\.$|cannot be undone|permanently removed/);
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
