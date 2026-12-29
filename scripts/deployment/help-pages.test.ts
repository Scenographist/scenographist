import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { writeHelpPages } from "./help-pages";

const SHELL = readFileSync(resolve(import.meta.dirname, "../../client/index.html"), "utf8");
const article = (title: string, extra = "") => `---\ntitle: ${title}\nsection: examples\norder: 1\naudience: All\nuseCase: Cut "one" & check\nversion: 1.0.0\nupdated: 2026-12-27\n${extra}---\nText.\n`;

function build(origin: string | undefined, files: Record<string, string>) {
  const dir = mkdtempSync(join(tmpdir(), "help-pages-"));
  mkdirSync(join(dir, "content"));
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, "content", name), text);
  writeFileSync(join(dir, "index.html"), SHELL);
  writeFileSync(join(dir, "robots.txt"), "User-agent: *\n");
  return { dir, run: () => writeHelpPages(dir, origin, join(dir, "content")), read: (file: string) => readFileSync(join(dir, file), "utf8") };
}

test("each public article gets a page with its own title and description, and one about a feature that is off gets none", () => {
  const site = build("https://help.example.test/", { "cut.md": article("Cut <one> $&"), "video.md": article("Video", "capability: generation.video\n") });
  try {
    assert.deepEqual(site.run(), ["/", "/knowledge", "/knowledge/examples/cut"]);
    const page = site.read("knowledge/examples/cut.html");
    assert(page.includes("<title>Cut &lt;one> $&amp; - Scenographist Help</title>"));
    assert(page.includes('<meta name="description" content="Cut &quot;one&quot; &amp; check." />'));
    assert(page.includes('<div id="root">'));
    assert(site.read("knowledge.html").includes("<title>Scenographist Help</title>"));
    assert(!existsSync(join(site.dir, "knowledge/examples/video.html")));
    assert.deepEqual(site.read("sitemap.xml").match(/<loc>.*?<\/loc>/g), ["/", "/knowledge", "/knowledge/examples/cut"].map((path) => `<loc>https://help.example.test${path}</loc>`));
    assert.match(site.read("robots.txt"), /\nSitemap: https:\/\/help\.example\.test\/sitemap\.xml\n$/);
  } finally {
    rmSync(site.dir, { recursive: true, force: true });
  }
});

test("a build that does not know its address writes no sitemap", () => {
  const site = build("", { "cut.md": article("Cut") });
  try {
    site.run();
    assert(!existsSync(join(site.dir, "sitemap.xml")));
    assert.equal(site.read("robots.txt"), "User-agent: *\n");
  } finally {
    rmSync(site.dir, { recursive: true, force: true });
  }
});
