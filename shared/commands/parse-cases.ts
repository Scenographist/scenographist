/** Synthetic commands and readings. The browser and Worker tests both run them (#1391). Not the product's commands. */
import type { CommandSpec, Reading } from "./parse";

export const sampleSpecs: CommandSpec[] = [
  { name: "paint", aliases: ["draw image"], args: [{ name: "prompt", type: "text", rest: true, required: true }], flags: [
    { name: "ar", type: "ratio" }, { name: "size", type: "size" }, { name: "seed", type: "seed" }, { name: "n", type: "count" },
    { name: "quality", type: "choice", choices: ["draft", "final"] }, { name: "tiled", type: "switch" } ] },
  { name: "film", args: [{ name: "from", type: "ref", kinds: ["viewpoint"], required: true }], flags: [
    { name: "for", type: "duration", required: true }, { name: "fps", type: "fps" }, { name: "res", type: "resolution" } ] },
  { name: "shift", args: [{ name: "object", type: "ref", kinds: ["object"], required: true }, { name: "by", type: "length", required: true }, { name: "side", type: "choice", choices: ["left", "right"] }] },
  { name: "version save", args: [{ name: "name", type: "text" }] },
  { name: "version compare", args: [{ name: "a", type: "ref", kinds: ["take"], required: true }, { name: "b", type: "ref", kinds: ["take"], required: true }] },
  { name: "attach", args: [], flags: [{ name: "file", type: "ref", kinds: ["file"], required: true }] },
];
const ok = (command: string, values: Extract<Reading, { kind: "ok" }>["values"]): Reading => ({ kind: "ok", command, values });

export const parseCases: [text: string, reading: Reading, locale?: "fr" | "ar" | "tr"][] = [
  // Not commands.
  ["A hall with 3/4 light", { kind: "text", text: "A hall with 3/4 light" }],
  ["//paint is a word", { kind: "text", text: "/paint is a word" }],
  // Text, quotes and flags.
  ["/paint a long hall", ok("paint", { prompt: "a long hall" })],
  ["  /PAINT a  hall --ar 16:9 at night --tiled", ok("paint", { prompt: "a hall at night", ar: { across: 16, down: 9 }, tiled: true })],
  ["/draw image a hall", ok("paint", { prompt: "a hall" })],
  ['/paint "a --ar hall" --quality=FINAL', ok("paint", { prompt: "a --ar hall", quality: "final" })],
  ['/paint a 6" pipe, the "big" one and say "hi".', ok("paint", { prompt: 'a 6" pipe, the "big" one and say "hi".' })],
  ["/paint @Bench in #1 place", ok("paint", { prompt: "@Bench in #1 place" })],
  ["/paint “a hall” —ar 2.39:1", ok("paint", { prompt: "a hall", ar: { across: 2.39, down: 1 } })],
  ["/paint a hall —dark", ok("paint", { prompt: "a hall —dark" })],
  ["/paint x --size 1920×1080 --seed 0 --n 4", ok("paint", { prompt: "x", size: { width: 1920, height: 1080 }, seed: 0, n: 4 })],
  // References.
  ['/shift @"Long bench" 1.2 m left', ok("shift", { object: { kind: "object", name: "Long bench" }, by: 1.2, side: "left" })],
  ['/shift @"take:3" -4\'6"', ok("shift", { object: { kind: "object", name: "take:3" }, by: -1.3716 })],
  ["/version compare @take:3 @take:4", ok("version compare", { a: { kind: "take", name: "3" }, b: { kind: "take", name: "4" } })],
  ['/attach --file=@file:"plan 2.pdf"', ok("attach", { file: { kind: "file", name: "plan 2.pdf" } })],
  ["/film #Entry --for 1m30s --fps 23.976 --res 4K", ok("film", { from: { kind: "viewpoint", name: "Entry" }, for: 90, fps: 23.976, res: "4k" })],
  ["/film #Entry --for 30 s", ok("film", { from: { kind: "viewpoint", name: "Entry" }, for: 30 })],
  // A missing unit or a number with two readings is a question.
  ["/shift @Bench 2", { kind: "ask", command: "shift", arg: "by", about: "missing-unit", text: "2" }],
  ["/shift @Bench 2 left", { kind: "ask", command: "shift", arg: "by", about: "missing-unit", text: "2" }],
  ["/shift @Bench 1,200m", { kind: "ask", command: "shift", arg: "by", about: "ambiguous-number", text: "1,200m" }],
  ["/film #Entry --for 30", { kind: "ask", command: "film", arg: "for", about: "missing-unit", text: "30" }],
  ["/film #Entry --for 5s --res 1080", { kind: "ask", command: "film", arg: "res", about: "missing-unit", text: "1080" }],
  // The writer's language decides what a comma means.
  ["/shift @Banc 1,2 m", ok("shift", { object: { kind: "object", name: "Banc" }, by: 1.2 }), "fr"],
  ["/shift @Bench ١٫٢م", ok("shift", { object: { kind: "object", name: "Bench" }, by: 1.2 }), "ar"],
  // Not finished yet.
  ["/", { kind: "incomplete", next: ["attach", "draw", "film", "paint", "shift", "version"] }],
  ["/version", { kind: "incomplete", next: ["version compare", "version save"] }],
  ["/version save", ok("version save", {})],
  ["/paint", { kind: "incomplete", command: "paint", missing: "prompt" }],
  ["/paint x --ar", { kind: "incomplete", command: "paint", missing: "ar" }],
  ['/paint "a hall', { kind: "incomplete", command: "paint", unclosedQuote: true }],
  ["/film #Entry", { kind: "incomplete", command: "film", missing: "for" }],
  // Refused, and never sent on as a prompt.
  ["/piant a hall", { kind: "error", reason: "unknown-command", text: "piant", near: ["paint"] }],
  ["/version sav", { kind: "error", reason: "unknown-command", text: "version sav", near: ["version save"] }],
  ["/home/me/plan.pdf", { kind: "error", reason: "unknown-command", text: "home/me/plan.pdf", near: [] }],
  ["/ paint a hall", ok("paint", { prompt: "a hall" })],
  ["/paint a hall --yes", { kind: "error", reason: "unknown-flag", command: "paint", text: "yes", near: [] }],
  ["/paint a hall --sead 4", { kind: "error", reason: "unknown-flag", command: "paint", text: "sead", near: ["seed"] }],
  ["/paint x --seed 1 --seed 2", { kind: "error", reason: "repeated-flag", command: "paint", arg: "seed" }],
  ["/paint x --tiled=no", { kind: "error", reason: "unexpected-value", command: "paint", arg: "tiled" }],
  ["/paint x --ar --tiled", { kind: "error", reason: "missing-value", command: "paint", arg: "ar" }],
  ["/paint x --quality best", { kind: "error", reason: "not-a-choice", command: "paint", arg: "quality", text: "best" }],
  ["/paint x --size 0x100", { kind: "error", reason: "not-readable", command: "paint", arg: "size", text: "0x100" }],
  ["/paint x --n 0", { kind: "error", reason: "not-readable", command: "paint", arg: "n", text: "0" }],
  ["/film #Entry --for 30s1m", { kind: "error", reason: "not-readable", command: "film", arg: "for", text: "30s1m" }],
  ["/shift Bench 1m", { kind: "error", reason: "wrong-reference", command: "shift", arg: "object", text: "Bench" }],
  ["/shift @take:3 1m", { kind: "error", reason: "wrong-reference", command: "shift", arg: "object", text: "@take:3" }],
  ["/shift #Entry 1m", { kind: "error", reason: "wrong-reference", command: "shift", arg: "object", text: "#Entry" }],
  ["/shift @Bench 1m left now", { kind: "error", reason: "too-many", command: "shift", text: "now" }],
  [`/paint ${"x".repeat(10_000)}`, { kind: "error", reason: "too-long" }],
];
