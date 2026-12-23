import { useRef } from "react";

/** Controlled Studio dialogs also open from shortcuts, without a Radix Trigger. */
export function useDialogReturnFocus() {
  const opener = useRef<HTMLElement | null>(null);
  return {
    onOpenAutoFocus() {
      opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    },
    onCloseAutoFocus(event: Event) {
      if (opener.current?.isConnected && opener.current !== document.body) {
        event.preventDefault();
        opener.current.focus({ preventScroll: true });
      }
    },
  };
}
