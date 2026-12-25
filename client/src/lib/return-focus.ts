/**
 * One rule for where focus goes when a dialog or sheet closes (#543). The
 * shared DialogContent, SheetContent and AlertDialogContent use it, so a dialog
 * opened by a shortcut or from the palette, without a Radix trigger, returns
 * focus too. In order:
 *
 *  1. Focus already moved on (a command focused a field, another dialog
 *     opened): leave it there.
 *  2. The control focused when the dialog opened. If that was inside another
 *     dialog that has since closed (the palette), the control before that one.
 *  3. The dialog's own Radix trigger.
 *  4. Nothing was focused, or the control is gone: the open dialog underneath,
 *     else the page's <main>. Not a button: Enter or Space there would press
 *     it, where the workspace's own keys worked before the dialog opened.
 */
import type { ComponentPropsWithoutRef } from "react";
import type { Content } from "@radix-ui/react-dialog";

/** Every dialog that has not finished closing, oldest first, with what to return to. */
const openers = new Map<Element, HTMLElement[]>();
/** Work held until no dialog is open or closing; see onceFocusReturned. */
const waiting = new Set<() => void>();
/** The <main> holding focus only because there was nothing better. */
let resting: HTMLElement | null = null;

/** No control holds focus: the page body does, or <main> stands in for it. Page
 * code asks this, never `=== document.body`, before it uses or takes focus. */
export function nothingFocused() {
  const active = document.activeElement;
  return !active || active === document.body || active === resting;
}

/**
 * Runs once every open dialog has closed and returned focus, or at once when
 * there is none. While a dialog fades out the body can hold focus for a moment;
 * a page that takes focus then would keep it from the opener. Returns a cancel.
 */
export function onceFocusReturned(run: () => void) {
  if (openers.size) waiting.add(run);
  else run();
  return () => void waiting.delete(run);
}

function rememberOpener(dialog: Element) {
  const active = document.activeElement;
  const others = Array.from(openers).reverse();
  if (nothingFocused()) {
    // A dialog removed in this same step was holding focus: use its openers.
    openers.set(dialog, others.find(([other]) => !other.isConnected)?.[1] ?? []);
  } else if (active instanceof HTMLElement) {
    openers.set(dialog, [active, ...(others.find(([other]) => other.contains(active))?.[1] ?? [])]);
  }
}

/** Focuses the first of these that is still on the page and can take focus. */
export function focusFirstOf(targets: readonly (HTMLElement | null | undefined)[]) {
  return targets.some((target) => {
    if (!target?.isConnected || target.closest('[role$="dialog"][data-state="closed"]')) return false;
    target.focus({ preventScroll: true });
    // Hidden and disabled elements ignore focus().
    return document.activeElement === target;
  });
}

function rest() {
  const under = Array.from(document.querySelectorAll<HTMLElement>('[role$="dialog"][data-state="open"]')).pop();
  if (focusFirstOf([under])) return;
  const main = document.querySelector("main");
  if (!main) return;
  // Focusable only while it holds focus, so a click on the page never lands on it.
  main.tabIndex = -1;
  main.style.outline = "none";
  resting = main;
  main.addEventListener("blur", () => {
    main.removeAttribute("tabindex");
    main.style.outline = "";
    resting = null;
  }, { once: true });
  main.focus({ preventScroll: true });
}

function returnFocus(event: Event, dialog: Element) {
  const targets = openers.get(dialog) ?? [];
  openers.delete(dialog);
  // The dialog's own handler chose the target.
  if (event.defaultPrevented) return;
  if (!nothingFocused() && !dialog.contains(document.activeElement)) event.preventDefault();
  else if (focusFirstOf(targets)) event.preventDefault();
  // Radix focuses the trigger, if there is one, after this handler.
  else queueMicrotask(() => { if (nothingFocused()) rest(); });
}

type FocusHandlers = Pick<ComponentPropsWithoutRef<typeof Content>, "onOpenAutoFocus" | "onCloseAutoFocus">;

/** Focus handlers for a Radix dialog's Content; the caller's own run first on close. */
export function returnFocusHandlers({ onOpenAutoFocus, onCloseAutoFocus }: FocusHandlers): Required<FocusHandlers> {
  return {
    onOpenAutoFocus(event) {
      rememberOpener(event.currentTarget as Element);
      onOpenAutoFocus?.(event);
    },
    onCloseAutoFocus(event) {
      const dialog = event.currentTarget as Element;
      onCloseAutoFocus?.(event);
      returnFocus(event, dialog);
      // After Radix's trigger and the resting place have had their turn.
      queueMicrotask(() => {
        if (openers.size) return;
        const runs = Array.from(waiting);
        waiting.clear();
        runs.forEach((run) => run());
      });
    },
  };
}
