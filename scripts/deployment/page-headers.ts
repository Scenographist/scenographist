import { readFileSync } from "node:fs";

/** The headers client/public/_headers puts on every page: its "/*" block. For stand-in servers in tests. */
export function pageHeaders(): Record<string, string> {
  const block = readFileSync(new URL("../../client/public/_headers", import.meta.url), "utf8").split("\n/*\n")[1].split("\n\n")[0];
  return Object.fromEntries(
    block.split("\n").map((line) => line.trim()).filter(Boolean)
      .map((line) => [line.slice(0, line.indexOf(":")), line.slice(line.indexOf(":") + 1).trim()]),
  );
}
