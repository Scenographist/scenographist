import { readdirSync, readFileSync } from "fs";
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import path from "path";
import runtimeErrorOverlay from "@replit/vite-plugin-runtime-error-modal";
import { buildManifestPlugin } from "./scripts/deployment/build-manifest";
import { helpPagesPlugin } from "./scripts/deployment/help-pages";

/**
 * What pdf.js fetches by name while it draws a page: character maps, fonts, decoders and a colour
 * profile, with their licences. Served from our own address; pdf-page.tsx points to them.
 * Left out: Liberation Sans, whose licence is GPL-2.0, and the serif and typewriter fonts (for all
 * three, the device's own font is used); the script engine; and the decoders for browsers without
 * WebAssembly, which the app needs anyway.
 */
const pdfFiles = (): Plugin => ({
  name: "pdf-files",
  apply: "build",
  generateBundle() {
    const from = path.resolve(import.meta.dirname, "node_modules/pdfjs-dist");
    const { version } = JSON.parse(readFileSync(path.join(from, "package.json"), "utf8"));
    for (const dir of ["cmaps", "iccs", "standard_fonts", "wasm"])
      for (const name of readdirSync(path.join(from, dir)))
        if (!/liberation|foxit(fixed|serif)|quickjs|_nowasm_/i.test(name))
          this.emitFile({ type: "asset", fileName: `assets/pdfjs-${version}/${dir}/${name}`, source: readFileSync(path.join(from, dir, name)) });
  },
});

export default defineConfig({
  plugins: [
    react(),
    runtimeErrorOverlay(),
    // #474: writes the build id into the shell and dist/public/build.json.
    buildManifestPlugin(),
    // Titles and the sitemap of public Help; after the seal, because it copies the shell.
    helpPagesPlugin(),
    pdfFiles(),
    ...(process.env.NODE_ENV !== "production" &&
    process.env.REPL_ID !== undefined
      ? [
          await import("@replit/vite-plugin-cartographer").then((m) =>
            m.cartographer(),
          ),
          await import("@replit/vite-plugin-dev-banner").then((m) =>
            m.devBanner(),
          ),
        ]
      : []),
  ],
  resolve: {
    alias: {
      "@": path.resolve(import.meta.dirname, "client", "src"),
      "@shared": path.resolve(import.meta.dirname, "shared"),
      "@assets": path.resolve(import.meta.dirname, "attached_assets"),
    },
  },
  root: path.resolve(import.meta.dirname, "client"),
  build: {
    outDir: path.resolve(import.meta.dirname, "dist/public"),
    emptyOutDir: true,
  },
  server: {
    fs: {
      strict: true,
      deny: ["**/.*"],
    },
  },
});
