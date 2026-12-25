// Focused shell (#149): rail, breadcrumb workspace chooser, More and Commands,
// against synthetic users and empty fixture responses only.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { queryClient } from "@/lib/queryClient";
import App from "@/App";

globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;
Element.prototype.scrollIntoView ??= () => {};

const user = { id: "user-shell", email: "shell@example.test", firstName: "Sam", lastName: "Fixture", subscriptionTier: "concept" };
function serve(me: object) {
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const url = new URL(String(input), "http://shell.test");
    if (url.pathname === "/api/auth/user") return Response.json(me);
    if (url.pathname === "/api/stripe/products") return Response.json({ data: [] });
    if (url.pathname === "/api/usage/scenes") return Response.json({ scenes: [] });
    return Response.json([]);
  }));
}
const open = (path: string) => {
  window.history.replaceState(null, "", path);
  return render(<App />);
};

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

describe("rail", () => {
  it("keeps only Scenes and the returning user's last workspace", async () => {
    window.localStorage.setItem("scenographist.shell.workspace", JSON.stringify({ id: "studio", href: "/studio/scene-7" }));
    serve(user);
    open("/files");
    const rail = await screen.findByRole("navigation", { name: "Primary" });
    const links = within(rail).getAllByRole("link").filter((a) => a.getAttribute("data-testid") !== "link-logo");
    expect(links.map((a) => a.textContent?.replace(/S$/, ""))).toEqual(["Scenes", "Studio"]);
    expect(within(rail).getByTestId("link-active-workspace").getAttribute("href")).toBe("/studio/scene-7");
    expect(rail.textContent).toContain("Apps, Jobs, Files and Account are in More");
    for (const gone of ["link-draw", "link-voice", "link-apps", "link-render-queue", "button-user-menu"]) expect(within(rail).queryByTestId(gone)).toBeNull();
  });
});

describe("workspace chooser", () => {
  it("lists every workspace with its keys, says why Review and Operations are unavailable, and returns focus on Esc", async () => {
    serve(user);
    open("/dashboard");
    const trigger = await screen.findByRole("button", { name: /Switch workspace/ });
    expect(trigger.textContent).toBe("Workspace");
    fireEvent.click(trigger);
    const list = await screen.findByRole("navigation", { name: "Workspaces" });
    expect(within(list).getByRole("link", { name: /First project/ }).getAttribute("href")).toBe("/projects/new");
    expect(within(list).getByRole("link", { name: /Experience Studio/ }).getAttribute("href")).toBe("/studio");
    expect(within(list).getByRole("link", { name: /Connect/ }).textContent).toContain("G C");
    const review = within(list).getByRole("button", { name: /Review and installation/ });
    expect(review.getAttribute("aria-disabled")).toBe("true");
    expect(review.textContent).toContain("Open a scene first");
    const ops = within(list).getByTestId("workspace-operations-locked");
    expect(ops.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(ops);
    expect(ops.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText(/Operations needs the Admin role/)).toBeTruthy();
    expect(screen.queryByTestId("link-operations")).toBeNull();
    expect(screen.queryByTestId("link-workspace-operations")).toBeNull();
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("navigation", { name: "Workspaces" })).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(trigger));
  });

  it("G then F opens First project from anywhere outside a field", async () => {
    serve(user);
    open("/files");
    await screen.findByRole("button", { name: /Switch workspace/ });
    act(() => {
      fireEvent.keyDown(window, { key: "g" });
      fireEvent.keyDown(window, { key: "f" });
    });
    // First project is /projects/new, which opens the New scene sheet over Scenes.
    expect(await screen.findByRole("dialog", { name: "New scene" })).toBeTruthy();
    expect(window.location.pathname).toBe("/dashboard");
  });

  it("S, the Studio row's key, keeps the open scene like the row does", async () => {
    serve(user);
    open("/studio/scene-7?review=1");
    await screen.findByRole("button", { name: /Switch workspace/ });
    act(() => {
      fireEvent.keyDown(window, { key: "s" });
    });
    await waitFor(() => expect(window.location.pathname).toBe("/studio/scene-7"));
    expect(window.location.search).toBe("");
  });

  it("gives an operator on Operations one link-operations (the rail) and a separate chooser row", async () => {
    serve({ ...user, isSuperAdmin: true });
    open("/admin");
    fireEvent.click(await screen.findByRole("button", { name: /Switch workspace/ }));
    const list = await screen.findByRole("navigation", { name: "Workspaces" });
    expect(screen.getAllByTestId("link-operations")).toHaveLength(1);
    expect(within(screen.getByRole("navigation", { name: "Primary" })).getByTestId("link-operations")).toBeTruthy();
    expect(within(list).getByTestId("link-workspace-operations").getAttribute("href")).toBe("/admin");
  });
});

describe("session", () => {
  it("keeps the shell and the page in place when a signed-in session expires", async () => {
    serve(user);
    open("/files");
    const chooser = await screen.findByRole("button", { name: /Switch workspace/ });
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) =>
      new URL(String(input), "http://shell.test").pathname === "/api/auth/user" ? new Response("{}", { status: 401 }) : Response.json([]),
    ));
    await act(() => queryClient.refetchQueries({ queryKey: ["/api/auth/user"] }));
    expect(await screen.findByText(/^Session expired/)).toBeTruthy();
    expect(chooser.isConnected).toBe(true);
    expect(window.location.pathname).toBe("/files");
  });
});

describe("More", () => {
  it("holds Apps, Jobs, Files and the account in one disclosure, also reachable from Commands", async () => {
    serve(user);
    open("/dashboard");
    const more = await screen.findByRole("button", { name: /^More: new scene,\s*apps, jobs, files, account$/ });
    // Phones only, like the row it names: from md up the name starts at apps.
    expect(within(more).getByText("new scene,").className).toBe("md:hidden");
    fireEvent.click(more);
    const nav = await screen.findByRole("navigation", { name: "More" });
    expect(within(nav).getAllByRole("link").map((a) => [a.querySelector("span")?.textContent, a.getAttribute("href")])).toEqual([
      ["New scene", "/projects/new"], ["Apps", "/apps"], ["Jobs", "/queue"], ["Files", "/files"], ["Tasks", "/tasks"],
    ]);
    const account = screen.getByRole("region", { name: "Account" });
    expect(within(account).getByTestId("more-account-name").textContent).toBe("Sam Fixture");
    expect(within(account).getByLabelText("Local time")).toBeTruthy();
    expect(within(account).getByRole("link", { name: /Settings/ }).getAttribute("href")).toBe("/settings");
    expect(within(account).getByRole("button", { name: /Sign out/ })).toBeTruthy();
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    await waitFor(() => expect(document.activeElement).toBe(more));

    fireEvent.click(screen.getByRole("button", { name: /^Open commands/ }));
    const palette = await screen.findByRole("dialog", { name: "Commands" });
    for (const label of ["Go to Scenes", "Open Apps", "Speak a brief (New scene)", "Sketch a reference (New scene)", "Open Jobs (render queue)", "Open Files", "Open Tasks", "Open Settings", "Open More: apps, jobs, files, account", "Switch workspace", "Workspace: First project", "Workspace: Connect"])
      expect(within(palette).getByText(label)).toBeTruthy();
    expect(within(palette).getByText("Workspace: Connect").parentElement?.textContent).toContain("g then c");
  });
});

describe("New scene", () => {
  it("has Speak and Sketch commands that run from Commands, and are off while another dialog is open", async () => {
    serve(user);
    open("/files");
    const commands = await screen.findByRole("button", { name: /^Open commands/ });
    const off = (palette: HTMLElement) => ["Speak a brief (New scene)", "Sketch a reference (New scene)"]
      .map((label) => within(palette).getByText(label).closest("[cmdk-item]")?.getAttribute("aria-disabled"));
    fireEvent.click(commands);
    // The command list is a dialog itself and does not count, or its own rows could never be run.
    expect(off(await screen.findByRole("dialog", { name: "Commands" }))).toEqual(["false", "false"]);
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Commands" })).toBeNull());
    // Over another dialog, New scene among them, they would start New scene again and empty its brief.
    const other = document.body.appendChild(document.createElement("div"));
    other.setAttribute("role", "dialog");
    fireEvent.click(commands);
    expect(off(await screen.findByRole("dialog", { name: "Commands" }))).toEqual(["true", "true"]);
    other.remove();
  });

  it("in More closes the panel, opens the creation sheet over Scenes and returns focus to More on Esc", async () => {
    serve(user);
    open("/files");
    const more = await screen.findByRole("button", { name: /^More: / });
    fireEvent.click(more);
    const row = within(await screen.findByRole("navigation", { name: "More" })).getByTestId("menu-new-scene");
    // Focus starts on the first row, never on Sign out (the first non-link).
    await waitFor(() => expect(document.activeElement?.getAttribute("data-testid")).toBe("menu-new-scene"));
    expect(row.textContent).toBe("New sceneBlank, sample or brief");
    // Phones only: from md up the top bar always shows New scene.
    expect(row.closest("li")?.className).toBe("md:hidden");
    fireEvent.click(row);
    const sheet = await screen.findByRole("dialog", { name: "New scene" });
    expect(window.location.pathname).toBe("/dashboard");
    await waitFor(() => expect(screen.queryByRole("navigation", { name: "More", hidden: true })).toBeNull());
    await waitFor(() => expect(sheet.contains(document.activeElement)).toBe(true));
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "New scene" })).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(more));
  });

  it("in the top bar is one link with a name that does not depend on its text", async () => {
    serve(user);
    open("/files");
    const header = await screen.findByTestId("button-new-scene-header");
    expect(header.tagName).toBe("A");
    expect(header.getAttribute("href")).toBe("/projects/new");
    expect(header.getAttribute("aria-label")).toBe("New scene");
    expect(header.querySelector("a, button")).toBeNull();
    expect(header.parentElement?.closest("a, button")).toBeNull();
  });
});

describe("status bar", () => {
  it("says offline and back online in words, not colour alone", async () => {
    serve(user);
    open("/dashboard");
    const status = await screen.findByTestId("connection-status");
    expect(status.textContent).toBe("Signed in");
    act(() => void window.dispatchEvent(new Event("offline")));
    expect(status.textContent).toBe("Offline · this page stays open; reconnect to save");
    act(() => void window.dispatchEvent(new Event("online")));
    expect(status.textContent).toBe("Signed in · back online");
  });
});

describe("disclosure triggers", () => {
  it("point aria-controls only at a panel that exists", async () => {
    serve(user);
    open("/dashboard");
    for (const name of [/Switch workspace/, /^More: /]) {
      const trigger = await screen.findByRole("button", { name });
      expect(trigger.getAttribute("aria-expanded")).toBe("false");
      expect(trigger.hasAttribute("aria-controls")).toBe(false);
      fireEvent.click(trigger);
      await waitFor(() => expect(document.getElementById(trigger.getAttribute("aria-controls") ?? "")).toBeTruthy());
      fireEvent.keyDown(document.activeElement!, { key: "Escape" });
      await waitFor(() => expect(trigger.hasAttribute("aria-controls")).toBe(false));
    }
  });
});
