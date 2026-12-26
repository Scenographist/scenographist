import autoprefixer from "autoprefixer";
import tailwindcss from "tailwindcss";

/**
 * Text follows the reader's own text size (WCAG 1.4.4): sizes and line heights
 * written in px, which the house rule gives (11 to 12.5 px), become rem at 16 px
 * to 1 rem. Nothing changes at the usual size.
 */
export const textInRem = () => ({
  postcssPlugin: "text-in-rem",
  Declaration: {
    "font-size": inRem,
    "line-height": inRem,
  },
});
function inRem(declaration) {
  for (let at = declaration.parent; at; at = at.parent) if (at.type === "atrule" && at.name === "media" && /print/.test(at.params)) return;
  declaration.value = declaration.value.replace(/(\d*\.?\d+)px\b/g, (_, px) => `${Number(px) / 16}rem`);
}

export default { plugins: [tailwindcss(), autoprefixer(), textInRem()] };
