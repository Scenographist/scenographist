import { afterEach, describe, expect, it } from "vitest";
import { currentWorkspace, locationLabel, readLastWorkspace, sceneIdOf, WORKSPACES, workspaceHref, writeLastWorkspace } from "./workspaces";

afterEach(() => window.localStorage.clear());

describe("workspaces (#149)", () => {
  it("lists the five workspaces in chooser order, with G-sequences for the three new ones", () => {
    expect(WORKSPACES.map((w) => w.label)).toEqual(["First project", "Experience Studio", "Review and installation", "Connect", "Operations"]);
    expect(Object.fromEntries(WORKSPACES.map((w) => [w.id, w.key]))).toEqual({ "first-project": "g f", studio: "s", review: "g r", connect: "g c", operations: "" });
  });

  it("derives the current workspace from existing routes only", () => {
    expect(currentWorkspace("/studio")).toBe("studio");
    expect(currentWorkspace("/studio/scene-1")).toBe("studio");
    expect(currentWorkspace("/studio/scene-1", "review=1")).toBe("review");
    expect(currentWorkspace("/studio", "review=1")).toBe("studio");
    expect(currentWorkspace("/admin/audit")).toBe("operations");
    for (const route of ["/dashboard", "/projects", "/apps", "/draw", "/voice", "/queue", "/settings", "/tasks", "/files"]) expect(currentWorkspace(route)).toBeNull();
  });

  it("keeps the scene when switching, and gives Review no destination without one", () => {
    expect(sceneIdOf("/studio/scene%201")).toBe("scene 1");
    expect(workspaceHref("studio", "s-1")).toBe("/studio/s-1");
    expect(workspaceHref("review", "s-1")).toBe("/studio/s-1?review=1");
    expect(workspaceHref("review")).toBeNull();
    expect(workspaceHref("first-project")).toBe("/projects/new");
    expect(workspaceHref("connect")).toBe("/apps");
    expect(workspaceHref("operations")).toBe("/admin");
  });

  it("names the breadcrumb's last item after the workspace or the page", () => {
    expect(locationLabel("/studio/s-1")).toBe("Experience Studio");
    expect(locationLabel("/studio/s-1", "review=1")).toBe("Review and installation");
    expect(locationLabel("/queue")).toBe("Jobs");
    expect(locationLabel("/draw")).toBe("Draw");
  });

  it("remembers the returning user's last workspace and ignores anything malformed", () => {
    expect(readLastWorkspace()).toBeNull();
    writeLastWorkspace({ id: "studio", href: "/studio/s-1" });
    expect(readLastWorkspace()).toEqual({ id: "studio", href: "/studio/s-1" });
    window.localStorage.setItem("scenographist.shell.workspace", JSON.stringify({ id: "studio", href: "https://elsewhere.example.test" }));
    expect(readLastWorkspace()).toBeNull();
    window.localStorage.setItem("scenographist.shell.workspace", "{not json");
    expect(readLastWorkspace()).toBeNull();
  });
});
