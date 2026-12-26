/**
 * Field's sheet (#156). It takes its own place between the scene and the thumb
 * actions, and beside the scene on a phone on its side, so the scene is drawn
 * whole above it and every control stays in use. It is not modal: nothing is
 * darkened. Close, Escape, Back or a swipe down on its top closes it.
 */
import type { ReactNode, Ref } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { X } from "lucide-react";
import { GrabHandle, useSwipeDown } from "./swipe-down";

// On a small screen with the keyboard up there is no room beside anything:
// there it lies over the thumb actions, at the bottom.
const place = [
  "relative z-10 flex max-h-[45dvh] shrink-0 flex-col gap-2 border-t bg-background px-4 pb-2 pt-4 text-sm outline-none",
  "[@media(max-height:500px)_and_(orientation:landscape)_and_(min-width:560px)]:max-h-none [@media(max-height:500px)_and_(orientation:landscape)_and_(min-width:560px)]:min-h-[13rem] [@media(max-height:500px)_and_(orientation:landscape)_and_(min-width:560px)]:w-[min(20rem,40%)] [@media(max-height:500px)_and_(orientation:landscape)_and_(min-width:560px)]:border-l [@media(max-height:500px)_and_(orientation:landscape)_and_(min-width:560px)]:border-t-0",
  "[@media(max-height:499px)_and_(max-width:559px)]:fixed [@media(max-height:499px)_and_(max-width:559px)]:inset-x-0 [@media(max-height:499px)_and_(max-width:559px)]:bottom-0 [@media(max-height:499px)_and_(max-width:559px)]:z-40 [@media(max-height:499px)_and_(max-width:559px)]:max-h-[60dvh] [@media(max-height:499px)_and_(max-width:559px)]:gap-1 [@media(max-height:499px)_and_(max-width:559px)]:py-1",
].join(" ");
/** The part that scrolls; the title and Close stay. */
export const sheetBody = "-mx-4 min-h-0 flex-1 overflow-y-auto overscroll-contain px-4";

/** Leaves the field being typed in, which saves it, as moving the focus does. */
export function leaveField() {
  const at = document.activeElement;
  if (at instanceof HTMLElement && at.closest('[role="dialog"]')) at.blur();
}
export function FieldSheet({ open, onClose, title, description, action, contentRef, onOpenAutoFocus, onCloseAutoFocus, children }: {
  open: boolean; onClose: () => void; title: ReactNode; description: ReactNode;
  /** A button kept beside the title where the sheet is short. */
  action?: ReactNode;
  contentRef?: Ref<HTMLDivElement>;
  onOpenAutoFocus?: (event: Event) => void; onCloseAutoFocus: (event: Event) => void;
  children: ReactNode;
}) {
  const swipe = useSwipeDown(onClose);
  return (
    <Dialog.Root modal={false} open={open} onOpenChange={(next) => !next && onClose()}>
      <Dialog.Content ref={contentRef} data-swipe-sheet className={place} onOpenAutoFocus={onOpenAutoFocus} onCloseAutoFocus={onCloseAutoFocus} onInteractOutside={(event) => event.preventDefault()}>
        <div data-testid="field-sheet-top" className="-mt-4 flex shrink-0 touch-none select-none flex-wrap items-center gap-x-2 pr-10 pt-4 [@media(max-height:499px)_and_(max-width:559px)]:mt-0 [@media(max-height:499px)_and_(max-width:559px)]:pt-0" {...swipe}>
          <GrabHandle className="[@media(max-height:499px)_and_(max-width:559px)]:hidden" />
          <Dialog.Title className="min-w-0 flex-1 truncate text-base font-semibold text-foreground [@media(max-height:500px)_and_(orientation:landscape)]:line-clamp-2 [@media(max-height:500px)_and_(orientation:landscape)]:whitespace-normal [@media(max-height:500px)_and_(orientation:landscape)]:break-words [@media(max-height:500px)_and_(orientation:landscape)]:text-sm [@media(max-height:500px)_and_(orientation:landscape)]:leading-tight">{title}</Dialog.Title>
          {action}
          <Dialog.Description className="basis-full text-xs text-muted-foreground [@media(max-height:640px)]:sr-only">{description}</Dialog.Description>
        </div>
        {children}
        <Dialog.Close onClick={leaveField} className="absolute right-1 top-1 inline-flex h-11 w-11 items-center justify-center rounded-sm opacity-70 hover:opacity-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-ring">
          <X className="h-4 w-4" aria-hidden /><span className="sr-only">Close</span>
        </Dialog.Close>
      </Dialog.Content>
    </Dialog.Root>
  );
}
