import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { creativeWorkflows } from "@shared/creative-workflows";
import { HELP_SECTIONS, isPublicArticle, LIVE_CAPABILITIES, parseHelpArticle } from "@shared/help-article";
import { articleText, HELP_SHORTCUTS, helpArticles, searchHelp } from "./help-articles";

const client = path.resolve(import.meta.dirname, "..");
const code = (readdirSync(client, { recursive: true }) as string[])
  .filter((file) => /\.tsx?$/.test(file) && !/\.test\.|help-articles|components\/help\//.test(file))
  .map((file) => readFileSync(path.join(client, file), "utf8"));
const source = code.join("\n");
const raw = (id: string) => readFileSync(path.resolve(client, "../../content/help", `${id}.md`), "utf8");

const valid = "---\ntitle: One\nsection: examples\norder: 1\naudience: All\nuseCase: Try\nversion: 1.0.0\nupdated: 2026-12-27\n---\nText.\n";

describe("article files", () => {
  it("reads headings, both kinds of list and wrapped paragraphs", () => {
    expect(parseHelpArticle("one", `${valid}wrapped\n\n## Next\n\n1. a\n2. b\n\n- c\n`).blocks).toEqual([
      { type: "paragraph", text: "Text. wrapped" }, { type: "heading", text: "Next" },
      { type: "list", ordered: true, items: ["a", "b"] }, { type: "list", ordered: false, items: ["c"] },
    ]);
  });

  it("refuses a missing, unknown or unreadable field", () => {
    for (const name of ["title", "section", "order", "audience", "useCase", "version", "updated"])
      expect(() => parseHelpArticle("one", valid.replace(new RegExp(`${name}: .*\n`), "")), name).toThrow(`missing ${name}`);
    for (const [from, to, message] of [["title: One", "title: One\ncolour: red", "unknown field"], ["examples", "other", "unknown section"],
      ["order: 1", "order: first", "whole number"], ["1.0.0", "new", "version"], ["2026-12-27", "yesterday", "updated"], ["Text.\n", "\n", "then text"]])
      expect(() => parseHelpArticle("one", valid.replace(from, to)), to).toThrow(message);
  });

  it("has every section, and the three chapters that had addresses before, in their order", () => {
    for (const section of HELP_SECTIONS) expect(helpArticles.some((article) => article.section === section), section).toBe(true);
    expect(helpArticles.filter((article) => article.section === "exhibition").map((article) => article.id)).toEqual(["visitor-reveal", "crew-drawing", "second-medium"]);
    expect(new Set(helpArticles.map((article) => article.title)).size).toBe(helpArticles.length);
  });

  it.each(helpArticles.map((article) => [article.id, article] as const))("%s names only pages, workflows and controls that exist", (id, article) => {
    const text = raw(id);
    for (const [, href] of Array.from(text.matchAll(/\]\(([^)]*)\)/g))) {
      const helped = /^\/help\/(.+)$/.exec(href);
      expect(helped ? helpArticles.some((entry) => entry.id === helped[1]) : source.includes(`path="${href}`), href).toBe(true);
    }
    if (article.workflow) expect(creativeWorkflows.some((card) => card.id === article.workflow)).toBe(true);
    // A name in bold is a control: the same words must be in the app's code.
    for (const [, name] of Array.from(text.matchAll(/\*\*([^*]+)\*\*/g))) expect(source.includes(name), name).toBe(true);
    // Whatever the small reader did not understand would show as marks.
    expect(articleText(article)).not.toMatch(/\*\*|`|\]\(|(^|\s)(#+|\d+\.|-) /);
  });
});

describe("public Help", () => {
  it("leaves out an article about a capability that is off", () => {
    const about = (capability: string) => parseHelpArticle("one", valid.replace("title: One", `title: One\ncapability: ${capability}`));
    expect(isPublicArticle(parseHelpArticle("one", valid))).toBe(true);
    expect(isPublicArticle(about("generation.video"))).toBe(false);
    for (const id of LIVE_CAPABILITIES) expect(isPublicArticle(about(id)), id).toBe(true);
  });

  it("names only capabilities that the Worker reports", () => {
    // worker/test/capabilities.test.ts holds this file to the Worker's own list.
    const contract = JSON.parse(readFileSync(path.resolve(client, "../../docs/contracts/capabilities.v1.json"), "utf8"));
    const known = contract.environments.production.capabilities.map((capability: { id: string }) => capability.id);
    for (const id of [...LIVE_CAPABILITIES, ...helpArticles.flatMap((article) => article.capability ?? [])]) expect(known).toContain(id);
  });

  it("moved the guides: old addresses redirect, and nothing in the app links to them", () => {
    const redirects = readFileSync(path.resolve(client, "../public/_redirects"), "utf8").split("\n").filter((line) => line && !line.startsWith("#"));
    expect(redirects).toEqual(["/guides /knowledge 301", "/guides/:chapter /knowledge/exhibition/:chapter 301"]);
    expect(source).not.toMatch(/["'`]\/guides/);
  });
});

it("lists only keys that the app registers", () => {
  for (const { id, key } of HELP_SHORTCUTS) {
    if (!id) continue;
    // From this id to the next one is one registration.
    const registered = code.flatMap((text) => text.split(/\bid: ?(?=["'])/).filter((part) => part.slice(1).startsWith(`${id}${part[0]}`)));
    expect(registered.length, id).toBeGreaterThan(0);
    for (const part of registered) expect(/key: ?["']([^"']*)["']/.exec(part)?.[1], id).toBe(key);
  }
});

describe("search", () => {
  const entries = helpArticles.map((article) => ({ id: article.id, title: article.title, text: articleText(article) }));
  const first = (query: string) => searchHelp(query, entries)[0]?.id;
  it("finds an article from a plain question", () => {
    expect(first("How do I change the width of an object?")).toBe("change-one-size");
    expect(first("sharing takes with a client")).toBe("send-the-right-take");
    expect(first("photoshop")).toBe("what-does-not-work-yet");
    expect(first("small gallery")).toBe("build-a-small-gallery");
  });
  it("puts a word in the title first, and finds nothing for a word nobody wrote", () => {
    expect(searchHelp("take", [{ title: "Other", text: "a take" }, { title: "Take one", text: "" }]).map((entry) => entry.title)).toEqual(["Take one", "Other"]);
    expect(searchHelp("xyzzy", entries)).toEqual([]);
    expect(searchHelp("?", entries)).toEqual([]);
  });
});
