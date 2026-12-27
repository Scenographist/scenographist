/**
 * Reads one typed slash command (#1391). Pure, so the browser and the Worker
 * read the same text the same way; the Worker always reads it again.
 *
 * The commands come in as `specs`: this file decides how text is read, not what
 * commands exist or what they are called (#1390, #1413). It never throws, and
 * never treats a mistyped command as a prompt.
 */
import { readLength, writeLength, type MeaningLocale } from "../spatial-meaning";

export const MAX_COMMAND_LENGTH = 10_000;
export const refKinds = ["object", "take", "file", "viewpoint"] as const;
export type RefKind = (typeof refKinds)[number];
export const resolutions = ["720p", "1080p", "1440p", "2160p", "2k", "4k", "8k"] as const;

export type ArgSpec = { name: string; required?: boolean } & (
  /** `rest`: the last argument, taking everything left that is not a flag. */
  | { type: "text"; rest?: boolean }
  | { type: "choice"; choices: readonly string[] }
  | { type: "ref"; kinds: readonly RefKind[] }
  | { type: "length" | "duration" | "size" | "ratio" | "resolution" | "fps" | "seed" | "count" }
  /** A flag that takes no value. */
  | { type: "switch" }
);
export interface CommandSpec {
  /** Lower case; a subcommand has a space: "render image". */
  name: string;
  aliases?: readonly string[];
  args: readonly ArgSpec[];
  flags?: readonly ArgSpec[];
}

/** Lengths are metres and durations seconds. */
export type Value = string | number | true | { width: number; height: number } | { across: number; down: number } | { kind: RefKind; name: string };
export type Question = "missing-unit" | "ambiguous-number";
export type Problem =
  | "too-long" | "unknown-command" | "unknown-flag" | "repeated-flag" | "missing-value" | "unexpected-value"
  | "too-many" | "not-readable" | "not-a-choice" | "wrong-reference";
export type Reading =
  /** Not a command. `//` sends the rest with one slash. */
  | { kind: "text"; text: string }
  | { kind: "ok"; command: string; values: Record<string, Value> }
  /** `next`: names that could follow. `missing`: the argument still needed. */
  | { kind: "incomplete"; command?: string; next?: string[]; missing?: string; unclosedQuote?: true }
  | { kind: "ask"; command: string; arg: string; about: Question; text: string }
  | { kind: "error"; reason: Problem; command?: string; arg?: string; text?: string; near?: string[] };

/** `raw` is what was typed, without a leading `--flag=`. */
interface Token { raw: string; value: string; quoted: boolean; flag?: string; mark?: "@" | "#"; ref?: string }

const space = /\s/;
const closes = (open: string, char: string) => char === '"' || (open === "“" && char === "”");
const fold = (text: string) => text.normalize("NFC").toLowerCase();

/** A quote opens only at the start of a word or value, so 6" stays six inches. */
function split(text: string): Token[] | "unclosed" {
  const tokens: Token[] = [];
  let i = 0;
  while (i < text.length) {
    if (space.test(text[i])) { i++; continue; }
    const token: Token = { raw: "", value: "", quoted: false };
    const flag = /^--([a-z][\w-]*)=/i.exec(text.slice(i, i + 80));
    if (flag) { token.flag = fold(flag[1]); i += flag[0].length; }
    const start = i;
    const mark = /^([@#])(?:(object|take|file|viewpoint):)?/i.exec(text.slice(i, i + 12));
    if (mark) {
      token.mark = mark[1] as "@" | "#";
      if (mark[2]) token.ref = fold(mark[2]);
      i += mark[0].length;
    }
    if (text[i] === '"' || text[i] === "“") {
      const open = text[i++];
      token.quoted = true;
      while (i < text.length && !closes(open, text[i])) {
        if (text[i] === "\\" && (text[i + 1] === '"' || text[i + 1] === "\\" || text[i + 1] === "”")) i++;
        token.value += text[i++];
      }
      if (i >= text.length) return "unclosed";
      i++;
      // "hi". in a sentence: the quotes are part of the text.
      if (i < text.length && !space.test(text[i])) {
        while (i < text.length && !space.test(text[i])) i++;
        token.quoted = false;
        token.value = text.slice(start, i);
      }
    } else while (i < text.length && !space.test(text[i])) token.value += text[i++];
    token.raw = text.slice(start, i);
    tokens.push(token);
  }
  return tokens;
}

/** Edits between two short words, counting a swap of neighbours as one. */
function distance(a: string, b: string): number {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array<number>(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) {
    d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
  }
  return d[a.length][b.length];
}
function nearest(word: string, names: readonly string[]): string[] {
  const typed = word.slice(0, 40);
  return Array.from(new Set(names))
    .map((name) => ({ name, far: typed && name.startsWith(typed) ? 0.5 : distance(typed, name) }))
    .filter(({ name, far }) => far <= Math.max(1, Math.min(2, Math.floor(name.length / 3))))
    .sort((a, b) => a.far - b.far || (a.name < b.name ? -1 : 1))
    .slice(0, 3).map(({ name }) => name);
}

type Read = { value: Value } | { ask: Question } | { problem: Problem };
const bare = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/;
const comma = /\d,\d/;
const nano = (value: number) => Math.round(value * 1e9) / 1e9 || 0;
const unreadable: Read = { problem: "not-readable" };
const whole = (text: string, min: number, max: number): Read =>
  /^\d{1,10}$/.test(text) && Number(text) >= min && Number(text) <= max ? { value: Number(text) } : unreadable;

function read(spec: ArgSpec, token: Token, locale: MeaningLocale): Read {
  if (spec.type === "ref") {
    if (!token.mark) return { problem: "wrong-reference" };
    const kind = (token.ref ?? (token.mark === "#" ? "viewpoint" : "object")) as RefKind;
    if (!token.value || !spec.kinds.includes(kind) || (token.mark === "#") !== (kind === "viewpoint")) return { problem: "wrong-reference" };
    return { value: { kind, name: token.value } };
  }
  if (spec.type === "text") return token.value ? { value: token.mark ? token.raw : token.value } : { problem: "missing-value" };
  if (token.mark) return unreadable;
  const text = token.value.trim();
  if (spec.type === "length") {
    // The reader accepts at most this much.
    if (!text || text.length > 140) return unreadable;
    const length = readLength({ text, locale });
    if (length.ok) return Number.isFinite(length.metres) ? { value: length.metres } : unreadable;
    return length.reason === "unsupported-notation" ? unreadable : { ask: length.reason };
  }
  const word = fold(text);
  if (spec.type === "choice") {
    const choice = spec.choices.find((c) => fold(c) === word);
    return choice === undefined ? { problem: "not-a-choice" } : { value: choice };
  }
  if (comma.test(word)) return { ask: "ambiguous-number" };
  switch (spec.type) {
    case "duration": {
      if (bare.test(word)) return { ask: "missing-unit" };
      const part = /^(\d+(?:\.\d+)?|\.\d+)\s*(ms|seconds?|secs?|s|minutes?|mins?|m|hours?|hrs?|h)\s*/;
      const seconds = (unit: string) => unit === "ms" ? 0.001 : unit[0] === "s" ? 1 : unit[0] === "m" ? 60 : 3600;
      let rest = word, total = 0, last = Infinity;
      while (rest) {
        const match = part.exec(rest);
        // Largest unit first, each once: 1m30s, never 30s1m.
        if (!match || seconds(match[2]) >= last) return unreadable;
        last = seconds(match[2]);
        total += Number(match[1]) * last;
        rest = rest.slice(match[0].length);
      }
      return total > 0 && Number.isFinite(total) ? { value: nano(total) } : unreadable;
    }
    case "size": {
      const match = /^(\d{1,6})[x×](\d{1,6})$/.exec(word);
      return match && Number(match[1]) && Number(match[2]) ? { value: { width: Number(match[1]), height: Number(match[2]) } } : unreadable;
    }
    case "ratio": {
      const match = /^(\d{1,4}(?:\.\d{1,3})?):(\d{1,4}(?:\.\d{1,3})?)$/.exec(word);
      return match && Number(match[1]) && Number(match[2]) ? { value: { across: Number(match[1]), down: Number(match[2]) } } : unreadable;
    }
    case "resolution":
      if (bare.test(word)) return { ask: "missing-unit" };
      return (resolutions as readonly string[]).includes(word) ? { value: word } : unreadable;
    case "fps": {
      const match = /^(\d{1,3}(?:\.\d{1,3})?)(?:\s*fps)?$/.exec(word);
      return match && Number(match[1]) ? { value: Number(match[1]) } : unreadable;
    }
    case "seed": return whole(word, 0, 4_294_967_295);
    case "count": return whole(word, 1, 9_999_999_999);
    default: return unreadable;
  }
}

/** The value at `i` and how many words it is: "1.2 m" and "30 s" are one value typed with a space. */
function valueAt(spec: ArgSpec, tokens: Token[], i: number, locale: MeaningLocale): [Token, number] {
  const token = tokens[i], next = tokens[i + 1];
  if ((spec.type === "length" || spec.type === "duration") && next && [token, next].every((t) => !t.quoted && !t.mark && !t.flag)) {
    const both: Token = { raw: `${token.raw} ${next.raw}`, value: `${token.value} ${next.value}`, quoted: false };
    if (!("value" in read(spec, token, locale)) && "value" in read(spec, both, locale)) return [both, 2];
  }
  return [token, 1];
}

export function parseCommand(input: string, specs: readonly CommandSpec[], locale: MeaningLocale = "en"): Reading {
  const text = input.trimStart();
  if (!text.startsWith("/")) return { kind: "text", text: input };
  if (text.startsWith("//")) return { kind: "text", text: text.slice(1) };
  if (text.length > MAX_COMMAND_LENGTH) return { kind: "error", reason: "too-long" };

  // The name is read first, so a mistyped one is reported whatever follows it.
  const named = specs.flatMap((spec) => [spec.name, ...(spec.aliases ?? [])].map((name) => ({ spec, words: name.split(" ") })));
  const typed = Array.from(text.slice(1).matchAll(/\S+/g)).slice(0, 4).map((m) => ({ word: fold(m[0]), end: 1 + m.index! + m[0].length }));
  const found = named.filter(({ words }) => words.every((w, i) => typed[i]?.word === w)).sort((a, b) => b.words.length - a.words.length)[0];
  if (!found) {
    const under = (n: number) => named.filter(({ words }) => words.length > n && words.slice(0, n).every((w, i) => typed[i]?.word === w));
    let depth = 0;
    while (depth < typed.length && under(depth + 1).length) depth++;
    const names = Array.from(new Set(under(depth).map(({ words }) => words.slice(0, depth + 1).join(" ")))).sort();
    if (depth === typed.length) return { kind: "incomplete", next: names };
    const word = typed.slice(0, depth + 1).map((t) => t.word).join(" ").slice(0, 80);
    return { kind: "error", reason: "unknown-command", text: word, near: nearest(word, names) };
  }
  const { spec } = found, command = spec.name;
  const tokens = split(text.slice(typed[found.words.length - 1].end));
  if (tokens === "unclosed") return { kind: "incomplete", command, unclosedQuote: true };

  const values: Record<string, Value> = {}, flags = spec.flags ?? [], loose: Token[] = [];
  /** Reads one value into `values`, or returns why not. */
  const take = (arg: ArgSpec, token: Token): Reading | undefined => {
    const got = read(arg, token, locale);
    if ("value" in got) { values[arg.name] = got.value; return; }
    const about = { command, arg: arg.name, text: token.raw.slice(0, 200) };
    return "ask" in got ? { kind: "ask", ...about, about: got.ask } : { kind: "error", ...about, reason: got.problem };
  };

  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    let name = token.flag;
    if (!name && !token.quoted && !token.mark) {
      if (/^--[a-z]/i.test(token.value)) name = fold(token.value.slice(2));
      // Phones turn "--" into a dash. Only a flag this command has is read that way.
      else if (/^[—–]/.test(token.value) && flags.some((f) => f.name === fold(token.value.slice(1)))) name = fold(token.value.slice(1));
    }
    if (!name) { loose.push(token); continue; }
    const flag = flags.find((f) => f.name === name);
    if (!flag) return { kind: "error", reason: "unknown-flag", command, text: name.slice(0, 80), near: nearest(name, flags.map((f) => f.name)) };
    if (flag.name in values) return { kind: "error", reason: "repeated-flag", command, arg: flag.name };
    if (flag.type === "switch") {
      if (token.flag) return { kind: "error", reason: "unexpected-value", command, arg: flag.name };
      values[flag.name] = true;
      continue;
    }
    if (token.flag) {
      const refused = take(flag, token);
      if (refused) return refused;
      continue;
    }
    const next = tokens[i + 1];
    if (!next) return { kind: "incomplete", command, missing: flag.name };
    if (next.flag || (!next.quoted && !next.mark && /^--[a-z]/i.test(next.value))) return { kind: "error", reason: "missing-value", command, arg: flag.name };
    const [value, used] = valueAt(flag, tokens, i + 1, locale);
    const refused = take(flag, value);
    if (refused) return refused;
    i += used;
  }

  let at = 0;
  for (const arg of spec.args) {
    if (at >= loose.length) {
      if (arg.required) return { kind: "incomplete", command, missing: arg.name };
      continue;
    }
    if (arg.type === "text" && arg.rest) {
      const rest = loose.slice(at);
      // One quoted text loses its quotes; quotes inside a longer text are part of it.
      const refused = take(arg, rest.length === 1 ? rest[0] : { raw: "", value: rest.map((t) => t.raw).join(" "), quoted: false });
      if (refused) return refused;
      at = loose.length;
      continue;
    }
    const [value, used] = valueAt(arg, loose, at, locale);
    const refused = take(arg, value);
    if (refused) return refused;
    at += used;
  }
  if (at < loose.length) return { kind: "error", reason: "too-many", command, text: loose[at].raw.slice(0, 200) };
  for (const flag of flags) if (flag.required && !(flag.name in values)) return { kind: "incomplete", command, missing: flag.name };
  return { kind: "ok", command, values };
}

const quote = (text: string) => `"${text.replace(/[\\"]/g, "\\$&")}"`;
function write(arg: ArgSpec, value: Value, locale: MeaningLocale): string {
  if (typeof value === "object") {
    if ("kind" in value) return `${value.kind === "viewpoint" ? "#" : "@"}${value.kind === "take" || value.kind === "file" ? `${value.kind}:` : ""}${quote(value.name)}`;
    return "width" in value ? `${value.width}x${value.height}` : `${value.across}:${value.down}`;
  }
  if (arg.type === "length") return quote(writeLength(value as number, locale));
  if (arg.type === "duration") return `${(value as number).toFixed(9).replace(/\.?0+$/, "")}s`;
  return typeof value === "string" && arg.type === "text" ? quote(value) : String(value);
}
/** The command as text that reads back to the same command: for history, recall and the generated reference. */
export function formatCommand(reading: { command: string; values: Record<string, Value> }, specs: readonly CommandSpec[], locale: MeaningLocale = "en"): string {
  const spec = specs.find((s) => s.name === reading.command);
  if (!spec) throw new RangeError(`No command named ${reading.command}`);
  const has = (arg: ArgSpec) => reading.values[arg.name] !== undefined;
  return [
    `/${spec.name}`,
    ...spec.args.filter(has).map((arg) => write(arg, reading.values[arg.name], locale)),
    ...(spec.flags ?? []).filter(has).map((f) => f.type === "switch" ? `--${f.name}` : `--${f.name} ${write(f, reading.values[f.name], locale)}`),
  ].join(" ");
}
