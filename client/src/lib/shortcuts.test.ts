import { afterEach, beforeAll, afterAll, expect, it, vi } from "vitest";
import { handleShortcut, registerShortcut, shortcutKey, SEQUENCE_MS, formatKey } from "./shortcuts";

const ev = (key: string, mods: Partial<Record<"shiftKey" | "ctrlKey" | "altKey" | "metaKey", boolean>> & { altGraph?: boolean } = {}) => {
  const { altGraph, ...rest } = mods;
  const e = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...rest });
  if (altGraph) Object.defineProperty(e, "getModifierState", { value: (k: string) => k === "AltGraph" });
  return e;
};

let off: (() => void)[] = [];
const ran: string[] = [];
const add = (id: string, key: string) => off.push(registerShortcut({ id, label: id, key, run: () => void ran.push(id) }));
beforeAll(() => window.addEventListener("keydown", handleShortcut));
afterAll(() => window.removeEventListener("keydown", handleShortcut));
afterEach(() => {
  off.forEach((fn) => fn());
  off = [];
  ran.length = 0;
});

it("keeps modifiers on letters and named keys", () => {
  expect(shortcutKey(ev("a"))).toBe("a");
  expect(shortcutKey(ev("A", { shiftKey: true }))).toBe("shift+a");
  expect(shortcutKey(ev("a", { metaKey: true }))).toBe("mod+a");
  expect(shortcutKey(ev("a", { ctrlKey: true }))).toBe("mod+a");
  expect(shortcutKey(ev("E", { metaKey: true, shiftKey: true }))).toBe("mod+shift+e");
  expect(shortcutKey(ev("Enter", { metaKey: true }))).toBe("mod+enter");
  expect(shortcutKey(ev("ArrowDown", { shiftKey: true }))).toBe("shift+arrowdown");
  // Letters outside A–Z keep Shift too.
  expect(shortcutKey(ev("É", { shiftKey: true }))).toBe("shift+é");
});

it("matches punctuation and digits as typed, whatever Shift or AltGr the layout needs", () => {
  // German QWERTZ: = is Shift+0; [ and ] are AltGr+8 / AltGr+9 (Ctrl+Alt on Windows).
  expect(shortcutKey(ev("=", { shiftKey: true }))).toBe("=");
  expect(shortcutKey(ev("[", { ctrlKey: true, altKey: true, altGraph: true }))).toBe("[");
  // Without a getModifierState, Ctrl+Alt is taken as AltGr.
  expect(shortcutKey({ key: "[", ctrlKey: true, altKey: true, metaKey: false, shiftKey: false })).toBe("[");
  expect(shortcutKey(ev("]", { altGraph: true }))).toBe("]");
  // French AZERTY: . is Shift+; and the digit row needs Shift.
  expect(shortcutKey(ev(".", { shiftKey: true }))).toBe(".");
  expect(shortcutKey(ev("2", { shiftKey: true }))).toBe("2");
  // Ctrl or ⌘ with a digit, without AltGr, is still a mod shortcut.
  expect(shortcutKey(ev("1", { ctrlKey: true }))).toBe("mod+1");
  expect(shortcutKey(ev("1", { metaKey: true }))).toBe("mod+1");
  // A real Ctrl+Alt (no AltGr) keeps mod, so it does not run a bare key.
  expect(shortcutKey(ev("1", { ctrlKey: true, altKey: true }))).toBe("mod+1");
});

it("runs the registered command from German and French layout key events", () => {
  add("explode-less", "-");
  add("explode-more", "=");
  add("exposure-down", ",");
  add("exposure-up", ".");
  add("lens-shorter", "[");
  add("lens-longer", "]");
  add("mode-2", "2");
  add("aspect", "shift+a");
  add("approve", "a");
  window.dispatchEvent(ev("=", { shiftKey: true })); // German Shift+0
  window.dispatchEvent(ev(".", { shiftKey: true })); // AZERTY Shift+;
  window.dispatchEvent(ev("[", { ctrlKey: true, altKey: true, altGraph: true })); // German AltGr+8 on Windows
  window.dispatchEvent(ev("]", { altGraph: true })); // AltGr reported by the browser
  window.dispatchEvent(ev("2", { shiftKey: true })); // AZERTY Shift+é
  window.dispatchEvent(ev("-")); // unshifted on US, UK, QWERTZ and AZERTY
  window.dispatchEvent(ev(","));
  expect(ran).toEqual(["explode-more", "exposure-up", "lens-shorter", "lens-longer", "mode-2", "explode-less", "exposure-down"]);
  ran.length = 0;
  window.dispatchEvent(ev("A", { shiftKey: true }));
  window.dispatchEvent(ev("a"));
  expect(ran).toEqual(["aspect", "approve"]);
});

it("still ignores punctuation typed into a field, but not mod shortcuts", () => {
  add("exposure-up", ".");
  add("lens-shorter", "[");
  add("select-all", "mod+a");
  const input = document.createElement("input");
  document.body.append(input);
  input.dispatchEvent(ev(".", { shiftKey: true }));
  input.dispatchEvent(ev("[", { ctrlKey: true, altKey: true, altGraph: true }));
  expect(ran).toEqual([]);
  input.dispatchEvent(ev("a", { ctrlKey: true }));
  expect(ran).toEqual(["select-all"]);
  input.remove();
});

it("refuses a Shift-modified punctuation or digit key, which could never run", () => {
  for (const key of ["shift+1", "shift+=", "mod+shift+["]) expect(() => add(key, key)).toThrow(/Unreachable shortcut/);
  expect(() => add("ok", "shift+a")).not.toThrow();
});

it("runs a two-key sequence (G then F) and lets the second key keep its own shortcut otherwise (#149)", () => {
  add("seq", "g f");
  add("single", "f");
  window.dispatchEvent(ev("g"));
  window.dispatchEvent(ev("f"));
  expect(ran).toEqual(["seq"]);
  window.dispatchEvent(ev("f"));
  expect(ran).toEqual(["seq", "single"]);
  // An unmatched second key is handled as itself.
  window.dispatchEvent(ev("g"));
  window.dispatchEvent(ev("x"));
  window.dispatchEvent(ev("f"));
  expect(ran).toEqual(["seq", "single", "single"]);
});

it("swallows the second key of a sequence that is turned off, instead of running its own shortcut (#149)", () => {
  off.push(registerShortcut({ id: "seq-review", label: "Review", key: "g r", run: () => void ran.push("seq-review"), enabled: () => false }));
  add("queue-retry", "r");
  window.dispatchEvent(ev("g"));
  const second = ev("r");
  window.dispatchEvent(second);
  expect(ran).toEqual([]);
  expect(second.defaultPrevented).toBe(true);
  // R alone still runs its own shortcut.
  window.dispatchEvent(ev("r"));
  expect(ran).toEqual(["queue-retry"]);
});

it("does not start a sequence while typing, and refuses a key that would shadow one", async () => {
  add("seq", "g c");
  const input = document.body.appendChild(document.createElement("input"));
  try {
    input.dispatchEvent(ev("g"));
    input.dispatchEvent(ev("c"));
    expect(ran).toEqual([]);
  } finally {
    input.remove();
  }
  expect(() => registerShortcut({ id: "lone-g", label: "G", key: "g", run: () => {} })).toThrow(/Duplicate shortcut/);
  const lone = registerShortcut({ id: "lone-h", label: "H", key: "h", run: () => {} });
  try {
    expect(() => registerShortcut({ id: "seq-h", label: "H then J", key: "h j", run: () => {} })).toThrow(/Duplicate shortcut/);
  } finally {
    lone();
  }
});

it("lets a sequence lapse after its time window", () => {
  add("seq", "g r");
  const now = Date.now();
  const spy = vi.spyOn(Date, "now").mockReturnValue(now);
  try {
    window.dispatchEvent(ev("g"));
    spy.mockReturnValue(now + SEQUENCE_MS + 1);
    window.dispatchEvent(ev("r"));
    expect(ran).toEqual([]);
  } finally {
    spy.mockRestore();
  }
});

it("formats a sequence for the palette and the ? overlay", () => {
  expect(formatKey("g f")).toBe("g then f");
  expect(formatKey("mod+k")).toBe("⌘ / Ctrl+k");
});

it("keeps a reserved key from the browser while it is off, except in text fields (#543)", () => {
  const run = vi.fn();
  let enabled = false;
  off.push(registerShortcut({ id: "undo", label: "Undo", key: "mod+z", run, enabled: () => enabled, reserved: true }));
  off.push(registerShortcut({ id: "plain", label: "Plain", key: "mod+j", run, enabled: () => false }));
  const press = (target: EventTarget, event: KeyboardEvent) => { target.dispatchEvent(event); return event.defaultPrevented; };
  const held = () => new KeyboardEvent("keydown", { key: "z", ctrlKey: true, bubbles: true, cancelable: true, repeat: true });
  const host = document.createElement("div");
  host.innerHTML = '<button></button><input type="checkbox"><select></select><input><textarea></textarea><div contenteditable="true"></div>';
  document.body.append(host);
  const [button, checkbox, select, input, textarea, editable] = Array.from(host.children);
  for (const target of [document.body, button, checkbox, select]) {
    expect(press(target, ev("z", { ctrlKey: true }))).toBe(true);
    expect(press(target, held())).toBe(true);
  }
  for (const target of [input, textarea, editable]) {
    expect(press(target, ev("z", { ctrlKey: true }))).toBe(false);
    expect(press(target, held())).toBe(false);
  }
  // Any other shortcut that is off still leaves its key to the browser.
  expect(press(document.body, ev("j", { ctrlKey: true }))).toBe(false);
  expect(run).not.toHaveBeenCalled();
  enabled = true;
  expect(press(document.body, ev("z", { ctrlKey: true }))).toBe(true);
  expect(press(document.body, held())).toBe(true);
  expect(run).toHaveBeenCalledTimes(1);
  host.remove();
});

it("runs nothing while a dialog that owns its keys is open, and forgets a half typed sequence", () => {
  const run = vi.fn();
  off.push(registerShortcut({ id: "undo", label: "Undo", key: "mod+z", run, reserved: true }));
  off.push(registerShortcut({ id: "far", label: "Far", key: "g f", run }));
  const press = (key: string, more = {}) => { const event = ev(key, more); document.body.dispatchEvent(event); return event.defaultPrevented; };
  const dialog = document.createElement("div");
  dialog.setAttribute("data-own-keys", "");
  dialog.dataset.state = "open";
  press("g");
  document.body.append(dialog);
  expect(press("z", { ctrlKey: true })).toBe(true);
  expect([press("g"), press("f")]).toEqual([false, false]);
  dialog.dataset.state = "closed";
  press("f");
  expect(run).not.toHaveBeenCalled();
  press("z", { ctrlKey: true });
  expect(run).toHaveBeenCalledTimes(1);
  dialog.remove();
});
