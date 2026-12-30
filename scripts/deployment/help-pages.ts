/**
 * Public Help pages in a finished client build. The app draws them all from one
 * shell, so without this every article would have the landing page's title:
 * each page gets a copy of the sealed shell with its own title and description.
 * Workers Static Assets serves knowledge/exhibition/crew-drawing.html at
 * /knowledge/exhibition/crew-drawing.
 *
 * A sitemap needs full addresses, so it is written only when the build knows
 * where it will be served: `npm run deploy` gives a production build its
 * PUBLIC_ORIGIN.
 */
import { appendFileSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { HELP_URL, isPublicArticle, parseHelpArticle, publicHref, publicTitle } from "../../shared/help-article";

const ARTICLES = resolve(import.meta.dirname, "../../content/help");
const escape = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/"/g, "&quot;");

export function writeHelpPages(outDir: string, origin = process.env.PUBLIC_ORIGIN, articlesDir = ARTICLES): string[] {
  const shell = readFileSync(join(outDir, "index.html"), "utf8");
  const articles = readdirSync(articlesDir).filter((file) => file.endsWith(".md")).sort()
    .map((file) => parseHelpArticle(file.slice(0, -3), readFileSync(join(articlesDir, file), "utf8"))).filter(isPublicArticle);
  const pages = [
    { path: HELP_URL, title: publicTitle(), about: "How to build, change and share a scene in Scenographist. Open without an account." },
    ...articles.map((article) => ({ path: publicHref(article), title: publicTitle(article), about: `${article.useCase}.` })),
  ];
  for (const { path, title, about } of pages) {
    let html = shell;
    const put = (find: RegExp, text: string) => {
      if (!find.test(html)) throw new Error(`The shell has no place for ${text}.`);
      html = html.replace(find, () => text);
    };
    put(/<title>[^<]*<\/title>/, `<title>${escape(title)}</title>`);
    put(/<meta name="description"[^>]*>/, `<meta name="description" content="${escape(about)}" />`);
    put(/<meta property="og:title"[^>]*>/, `<meta property="og:title" content="${escape(title)}" />`);
    put(/<meta property="og:description"[^>]*>/, `<meta property="og:description" content="${escape(about)}" />`);
    const file = join(outDir, `${path}.html`);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, html);
  }
  const addresses = ["/", ...pages.map((page) => page.path)];
  if (origin) {
    const site = new URL(origin).origin;
    writeFileSync(join(outDir, "sitemap.xml"), `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${addresses.map((path) => `  <url><loc>${escape(site + path)}</loc></url>\n`).join("")}</urlset>\n`);
    appendFileSync(join(outDir, "robots.txt"), `\nSitemap: ${site}/sitemap.xml\n`);
  }
  return addresses;
}

/** Vite plugin. It copies the shell, so it goes after buildManifestPlugin, which seals it. */
export function helpPagesPlugin() {
  return {
    name: "scenographist-help-pages",
    apply: "build" as const,
    writeBundle(options: { dir?: string }) {
      if (options.dir) writeHelpPages(options.dir);
    },
  };
}
