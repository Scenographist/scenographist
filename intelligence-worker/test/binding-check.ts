// The static check behind "INTEL_KEYS is read-only" (SCENO-INT-19, #599),
// as a function so the test can run it on the real sources and on known
// bypasses. It is lexical: it limits how `env` and `Env` may appear at all,
// so a binding cannot be reached by a computed name, an alias, a spread or a
// copy without failing here. readOnlyD1 and review are the other two layers.

/** Source without comments. String literals are kept, so env['INTEL_KEYS'] still counts. */
export const withoutComments = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`\\])\/\/[^\n]*/g, '$1');

/** The only forms in which `env` may appear: a typed parameter, a static member read, or one of three calls. */
const ENV_FORMS = [
  /^env: Env\b/,
  /^env\.(?!INTEL_KEYS\b)[A-Z][A-Z_]*\b(?!\s*\()/,
  /^env\.INTEL_KEYS\)/, // only inside readOnlyD1(, checked below
  /^env\)/, // registryFor(env), depsFor(env)
  /^env,/, // alertOwner(env, …)
];
const ENV_CALLERS = /(?:registryFor|depsFor|alertOwner)\($/;

/** Findings for one source file: an empty list means it passes. */
export function bindingFindings(name: string, text: string): string[] {
  const src = withoutComments(text);
  const findings: string[] = [];
  for (const m of src.matchAll(/\benv\b/g)) {
    const at = m.index!;
    const after = src.slice(at);
    const before = src.slice(Math.max(0, at - 40), at);
    const line = src.slice(src.lastIndexOf('\n', at) + 1, src.indexOf('\n', at) === -1 ? undefined : src.indexOf('\n', at)).trim();
    const form = ENV_FORMS.findIndex((re) => re.test(after));
    if (form === -1 || /[.?]\s*$/.test(before)) findings.push(`${name}: env used as \`${line}\``);
    else if (form === 2 && !/readOnlyD1\($/.test(before)) findings.push(`${name}: env.INTEL_KEYS outside readOnlyD1: \`${line}\``);
    else if ((form === 3 || form === 4) && !ENV_CALLERS.test(before)) findings.push(`${name}: env passed to an unlisted function: \`${line}\``);
  }
  // Env may only type an `env` parameter (or be declared), so no other name holds the bindings.
  for (const m of src.matchAll(/\bEnv\b/g)) {
    const before = src.slice(Math.max(0, m.index! - 20), m.index!);
    if (!/\benv: $/.test(before) && !/export interface $/.test(before)) findings.push(`${name}: Env used outside an env parameter`);
  }
  // The name itself, strings included, appears only in the allowed places.
  const allowed = name === 'index.ts' ? ['INTEL_KEYS: D1Like;', 'readOnlyD1(env.INTEL_KEYS)'] : name === 'stores.ts' ? ["'INTEL_KEYS is read-only: one SELECT statement only'"] : [];
  let rest = src;
  for (const ok of allowed) {
    if (rest.split(ok).length - 1 !== 1) findings.push(`${name}: expected exactly one ${ok}`);
    rest = rest.replace(ok, '');
  }
  if (/INTEL_KEYS|KEYS['"`]|['"`]INTEL_/.test(rest)) findings.push(`${name}: names INTEL_KEYS (or part of it) outside readOnlyD1`);
  for (const binding of ['INTEL_OBJECTS', 'INTEL_QUEUE', 'INTEL_DLQ_METRICS']) if (rest.includes(binding)) findings.push(`${name}: uses ${binding}`);
  return findings;
}
