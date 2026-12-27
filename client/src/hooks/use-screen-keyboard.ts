import { useEffect, useState, type RefObject } from "react";

const DOWN = { up: false, under: 0 };
/** An on-screen keyboard is taller than this; a browser's own bars that come and go are not. */
const TALL = 120;

/**
 * Whether the on-screen keyboard is up for a field in this box, and how much of the box is under it. Some browsers make
 * the page shorter for it; others, iPhones among them, leave the page as it is and only show less of it.
 */
export function useScreenKeyboard(box: RefObject<HTMLElement>, active: boolean) {
  const [keyboard, setKeyboard] = useState(DOWN);
  useEffect(() => {
    if (!active) return setKeyboard(DOWN);
    const view = window.visualViewport;
    let wide = window.innerWidth, tall = window.innerHeight, up = false;
    const look = () => {
      // Turned while typing, the page's old width is its new height without the keyboard.
      if (window.innerWidth !== wide) { tall = up ? wide : window.innerHeight; wide = window.innerWidth; }
      tall = Math.max(tall, window.innerHeight);
      // Zoomed in by hand, less is shown and no keyboard says why.
      const seen = view && view.scale < 1.1 ? view : { offsetTop: 0, height: window.innerHeight };
      const at = document.activeElement;
      // Once up it is up until the page has its height back: the row that hides for it would otherwise return under a
      // press that leaves the field.
      up = tall - Math.min(seen.height, window.innerHeight) > TALL && (up || (!!at?.matches("input, textarea") && !!box.current?.contains(at)));
      const under = up && box.current ? Math.max(0, Math.round(box.current.getBoundingClientRect().bottom - seen.offsetTop - seen.height)) : 0;
      setKeyboard((was) => (was.up === up && was.under === under ? was : { up, under }));
    };
    look();
    document.addEventListener("focusin", look);
    window.addEventListener("resize", look);
    view?.addEventListener("resize", look);
    view?.addEventListener("scroll", look);
    return () => {
      document.removeEventListener("focusin", look);
      window.removeEventListener("resize", look);
      view?.removeEventListener("resize", look);
      view?.removeEventListener("scroll", look);
    };
  }, [active]);
  return keyboard;
}
