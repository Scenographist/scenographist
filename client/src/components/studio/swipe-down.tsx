/** A sheet closes with a swipe down on its top (#156, #543). Its Close button does the same. */
import { useRef, type PointerEvent } from "react";
import { cn } from "@/lib/utils";

/** How far down its top is dragged before it closes, in pixels. */
export const SWIPE = 64;
/** For the top of a sheet marked data-swipe-sheet; controls in it keep their own pointer. */
export function useSwipeDown(onClose: () => void) {
  const from = useRef<{ id: number; y: number; sheet: HTMLElement }>();
  const end = (event: PointerEvent, close: boolean) => {
    const drag = from.current;
    if (!drag || drag.id !== event.pointerId) return;
    from.current = undefined;
    drag.sheet.style.transform = "";
    if (!close || event.clientY - drag.y < SWIPE) return;
    // A typed value is saved on leaving its field, by a swipe as by Close.
    if (document.activeElement instanceof HTMLElement && drag.sheet.contains(document.activeElement)) document.activeElement.blur();
    onClose();
  };
  return {
    onPointerDown: (event: PointerEvent<HTMLElement>) => {
      const sheet = event.currentTarget.closest<HTMLElement>("[data-swipe-sheet]");
      if (!sheet || event.button) return;
      // A touch beside a control can be given to it: go by where the finger is.
      const control = (event.target as Element).closest("button,input,textarea,select,a"), r = control?.getBoundingClientRect();
      if (r && event.clientX >= r.left && event.clientX <= r.right && event.clientY >= r.top && event.clientY <= r.bottom) return;
      from.current = { id: event.pointerId, y: event.clientY, sheet };
      event.currentTarget.setPointerCapture(event.pointerId);
    },
    onPointerMove: (event: PointerEvent<HTMLElement>) => { const drag = from.current; if (drag?.id === event.pointerId) drag.sheet.style.transform = `translateY(${Math.max(0, event.clientY - drag.y)}px)`; },
    onPointerUp: (event: PointerEvent<HTMLElement>) => end(event, true),
    onPointerCancel: (event: PointerEvent<HTMLElement>) => end(event, false),
  };
}
export const GrabHandle = ({ className }: { className?: string }) => <span aria-hidden className={cn("absolute left-1/2 top-1.5 h-1 w-10 -translate-x-1/2 rounded-full bg-muted-foreground/50", className)} />;
