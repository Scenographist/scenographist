import { useEffect, useState, type RefObject } from "react";

const DOWN = { up: false, under: 0 };
/** An on-screen keyboard is taller than this; a browser's own bars that come and go are not. */
const TALL = 120;
/** How long after the last field is left the keyboard counts as gone: longer than a press, and than the keyboard's way down. */
const GONE = 500;
/** The field somebody types in, if they are in one. */
export const typingIn = () => {
  const at = document.activeElement;
  return at instanceof HTMLElement && at.matches('textarea, input:not([type="checkbox"], [type="radio"], [type="range"])') ? at : null;
};

/** Whether the window is under this height for another reason than the keyboard: a keyboard that makes the page shorter
 * must not change the layout under the field that is typed in. */
export function useLowWindow(px: number) {
  const [low, setLow] = useState(() => window.innerHeight < px);
  useEffect(() => {
    let wide = window.innerWidth, timer: ReturnType<typeof setTimeout> | undefined;
    const look = () => {
      // A window that is turned gets another width too.
      if (window.innerHeight < px && window.innerWidth === wide && typingIn()) return;
      wide = window.innerWidth;
      setLow(window.innerHeight < px);
    };
    const left = () => { clearTimeout(timer); timer = setTimeout(look, GONE); };
    look();
    window.addEventListener("resize", look);
    document.addEventListener("focusout", left);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("resize", look);
      document.removeEventListener("focusout", left);
    };
  }, [px]);
  return low;
}

/**
 * Whether the on-screen keyboard is up for a field in this box, and how much of the box is under it. Some browsers make
 * the page shorter for it; others, iPhones among them, leave the page as it is and only show less of it.
 */
export function useScreenKeyboard(box: RefObject<HTMLElement>, active: boolean) {
  const [keyboard, setKeyboard] = useState(DOWN);
  useEffect(() => {
    if (!active) return setKeyboard(DOWN);
    const view = window.visualViewport;
    let wide = window.innerWidth, tall = window.innerHeight, up = false, timer: ReturnType<typeof setTimeout> | undefined;
    const inBox = () => !!box.current?.contains(typingIn());
    const look = () => {
      // Turned while typing, the page's old width is its new height without the keyboard.
      if (window.innerWidth !== wide) { tall = up ? wide : window.innerHeight; wide = window.innerWidth; }
      tall = Math.max(tall, window.innerHeight);
      // Zoomed in by hand, less is shown and no keyboard says why.
      const seen = view && view.scale < 1.1 ? view : { offsetTop: 0, height: window.innerHeight };
      // Once up it stays up for a moment after the field is left (gone): the row that hides for it would otherwise
      // return under the press that leaves it.
      up = tall - Math.min(seen.height, window.innerHeight) > TALL && (up || inBox());
      const under = up && box.current ? Math.max(0, Math.round(box.current.getBoundingClientRect().bottom - seen.offsetTop - seen.height)) : 0;
      setKeyboard((was) => (was.up === up && was.under === under ? was : { up, under }));
    };
    // With no field in use the page is as high as it gets, however low that is: beside another app, for one.
    const gone = () => {
      if (!typingIn()) tall = window.innerHeight;
      if (!inBox()) up = false;
      look();
    };
    const left = () => { clearTimeout(timer); timer = setTimeout(gone, GONE); };
    look();
    document.addEventListener("focusin", look);
    document.addEventListener("focusout", left);
    window.addEventListener("resize", look);
    view?.addEventListener("resize", look);
    view?.addEventListener("scroll", look);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("focusin", look);
      document.removeEventListener("focusout", left);
      window.removeEventListener("resize", look);
      view?.removeEventListener("resize", look);
      view?.removeEventListener("scroll", look);
    };
  }, [active]);
  return keyboard;
}
