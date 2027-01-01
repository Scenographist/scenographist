import { afterEach, describe, expect, it } from "vitest";
import { currentWorkspace, forgetScene, locationLabel, onScenes, readLastWorkspace, readOpenScene, sceneIdOf, WORKSPACES, workspaceHref, writeLastWorkspace, writeOpenScene } from "./workspaces";

afterEach(() => { window.localStorage.clear(); window.sessionStorage.clear(); });

describe("workspaces (#149)", () => {
  it("lists the five workspaces in chooser order, with G-sequences for the three new ones", () => {
    expect(WORKSPACES.map((w) => w.label)).toEqual(["First project", "Experience Studio", "Review and installation", "Connect", "Operations"]);
    expect(Object.fromEntries(WORKSPACES.map((w) => [w.id, w.key]))).toEqual({ "first-project": "g f", studio: "s", review: "g r", connect: "g c", operations: "" });
  });

  it("derives the current workspace from existing routes only", () => {
    expect(currentWorkspace("/studio/scene-1")).toBe("studio");
    expect(currentWorkspace("/studio/scene-1", "review=1")).toBe("review");
    // Only an old address now: it leads to the Studio home and must not replace the last workspace.
    expect(currentWorkspace("/studio")).toBeNull();
    expect(currentWorkspace("/admin/audit")).toBe("operations");
    expect(currentWorkspace("/apps")).toBe("connect");
    for (const route of ["/dashboard", "/projects", "/draw", "/queue", "/settings", "/tasks", "/files"]) expect(currentWorkspace(route)).toBeNull();
  });

  it("keeps the scene when switching, and gives Review no destination without one", () => {
    expect(sceneIdOf("/studio/scene%201")).toBe("scene 1");
    expect(workspaceHref("studio", "s-1")).toBe("/studio/s-1");
    expect(workspaceHref("review", "s-1")).toBe("/studio/s-1?review=1");
    expect(workspaceHref("studio")).toBe("/dashboard");
    expect(workspaceHref("review")).toBeNull();
    expect(workspaceHref("first-project")).toBe("/projects/new");
    expect(workspaceHref("connect")).toBe("/apps");
    expect(workspaceHref("operations")).toBe("/admin");
  });

  it("names the breadcrumb's last item after the workspace or the page", () => {
    expect(locationLabel("/studio/s-1")).toBe("Experience Studio");
    expect(locationLabel("/studio/s-1", "review=1")).toBe("Review and installation");
    expect(locationLabel("/queue")).toBe("Renders");
    expect(locationLabel("/draw")).toBe("Draw");
    expect(locationLabel("/references")).toBe("Knowledge");
    expect(locationLabel("/projects/p-1/references")).toBe("Knowledge");
    expect(locationLabel("/projects/p-1/estimates")).toBe("Projects");
    expect(locationLabel("/help/change-one-size")).toBe("Help");
    expect(locationLabel("/apps")).toBe("Connect");
    // Projects is a page under Scenes, with its own name and a way back (#353).
    expect(locationLabel("/projects")).toBe("Projects");
    expect(onScenes("/projects")).toBe(false);
    expect(onScenes("/dashboard")).toBe(true);
  });

  it("remembers this tab's open scene for the account that opened it", () => {
    expect(readOpenScene("user-a")).toBeUndefined();
    writeOpenScene("user-a", "s-1");
    expect(readOpenScene("user-a")).toBe("s-1");
    expect(readOpenScene("user-b")).toBeUndefined();
    expect(readOpenScene(undefined)).toBeUndefined();
    window.sessionStorage.setItem("scenographist.shell.open-scene", "{not json");
    expect(readOpenScene("user-a")).toBeUndefined();
  });

  it("remembers the returning user's last workspace and ignores anything malformed", () => {
    expect(readLastWorkspace("user-a")).toBeNull();
    writeLastWorkspace("user-a", { id: "studio", href: "/studio/s-1" });
    expect(readLastWorkspace("user-a")).toEqual({ id: "studio", href: "/studio/s-1" });
    window.localStorage.setItem("scenographist.shell.workspace", JSON.stringify({ account: "user-a", id: "studio", href: "https://elsewhere.example.test" }));
    expect(readLastWorkspace("user-a")).toBeNull();
    window.localStorage.setItem("scenographist.shell.workspace", "{not json");
    expect(readLastWorkspace("user-a")).toBeNull();
  });

  it("keeps the last workspace to the account that was there; one saved without an account is nobody's", () => {
    writeLastWorkspace("user-a", { id: "studio", href: "/studio/s-1" });
    expect(readLastWorkspace("user-b")).toBeNull();
    expect(readLastWorkspace(undefined)).toBeNull();
    window.localStorage.setItem("scenographist.shell.workspace", JSON.stringify({ id: "studio", href: "/studio/s-1" }));
    expect(readLastWorkspace("user-a")).toBeNull();
    expect(readLastWorkspace(undefined)).toBeNull();
  });

  it("forgets a scene that is gone, and only that one", () => {
    writeOpenScene("user-a", "s-1");
    writeLastWorkspace("user-a", { id: "review", href: "/studio/s-1?review=1" });
    forgetScene("user-a", "s-2");
    expect(readOpenScene("user-a")).toBe("s-1");
    expect(readLastWorkspace("user-a")?.href).toBe("/studio/s-1?review=1");
    forgetScene("user-a", "s-1");
    expect(readOpenScene("user-a")).toBeUndefined();
    expect(readLastWorkspace("user-a")).toBeNull();
  });
});
