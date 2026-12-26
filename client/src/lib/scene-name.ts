/** The name New scene proposes: one the destination does not already hold (#353). */
export function proposedSceneName(titles: string[], base?: string): string {
  const held = new Set(titles.map((title) => title.trim().toLowerCase()));
  if (base && !held.has(base.toLowerCase())) return base;
  // A blank scene counts on from the scenes there; a second sample from 2.
  let n = base ? 2 : titles.length + 1;
  while (held.has(`${base ?? "Scene"} ${n}`.toLowerCase())) n++;
  return `${base ?? "Scene"} ${n}`;
}
