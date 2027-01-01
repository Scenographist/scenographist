import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { render } from "@testing-library/react";
import { NoIndex } from "./no-index";

const publicFile = (name: string) => readFileSync(path.resolve(import.meta.dirname, "../../public", name), "utf8");
const robotsMeta = () => document.head.querySelector('meta[name="robots"]')?.getAttribute("content") ?? null;

describe("NoIndex", () => {
  it("asks search engines not to list the page while it is shown", () => {
    expect(robotsMeta()).toBeNull();
    const page = render(<NoIndex />);
    expect(robotsMeta()).toBe("noindex, nofollow");
    page.unmount();
    expect(robotsMeta()).toBeNull();
  });

  it("is rendered on review links", () => {
    const app = readFileSync(path.resolve(import.meta.dirname, "../App.tsx"), "utf8");
    const reviewBranch = app.slice(app.indexOf("if (review) {"), app.indexOf("<ReviewPage token="));
    expect(reviewBranch).toContain("<NoIndex />");
  });
});

describe("robots.txt", () => {
  const lines = publicFile("robots.txt").split("\n").map(line => line.trim()).filter(line => line && !line.startsWith("#"));
  const rules = (field: string) => lines.filter(line => line.startsWith(`${field}:`)).map(line => line.slice(field.length + 1).trim());
  const disallowed = rules("Disallow");
  const blocked = (url: string) => disallowed.some(prefix => url.startsWith(prefix));

  it("applies to every crawler", () => {
    expect(rules("User-agent")).toEqual(["*"]);
  });

  it("keeps review links, the API and the signed-in app away from crawlers", () => {
    for (const url of ["/package/some-token", "/review/some-token", "/api/review/some-token", "/api/exports/1/download", "/api/takes/1/publication/archive",
      "/dashboard", "/projects/12", "/projects/12/estimates", "/studio/12", "/files", "/references", "/projects/12/references", "/settings", "/queue", "/tasks", "/admin/users"])
      expect(blocked(url), url).toBe(true);
  });

  it("leaves the landing page, Help and legal pages open", () => {
    for (const url of ["/", "/guides", "/guides/visitor-reveal", "/knowledge", "/knowledge/exhibition/visitor-reveal", "/about.html", "/support.html", "/tos.html",
      "/privacy-policy.html", "/cookie-policy.html", "/favicon.png", "/landing/hero.webp", "/assets/index.js"])
      expect(blocked(url), url).toBe(false);
  });
});

describe("_headers", () => {
  it("marks review links noindex, nofollow", () => {
    const rule = /^\/review\/\*\n((?:[ \t]+.+\n?)+)/m.exec(publicFile("_headers"));
    expect(rule?.[1].trim().split("\n").map(line => line.trim())).toContain("X-Robots-Tag: noindex, nofollow");
  });
});
