/** Brings it into view inside the panel it is in, and leaves the page where it is: under a scene that
 * scrolls with the page, a pick in the scene would otherwise take the scene away. */
export function scrollWithin(element: Element, panel: string) {
  for (let box = element.parentElement; box; box = box.parentElement) {
    if (box.scrollHeight > box.clientHeight && /auto|scroll/.test(getComputedStyle(box).overflowY)) {
      const at = element.getBoundingClientRect(), room = box.getBoundingClientRect();
      if (at.top < room.top) box.scrollTop += at.top - room.top;
      else if (at.bottom > room.bottom) box.scrollTop += Math.min(at.bottom - room.bottom, at.top - room.top);
    }
    if (box.matches(panel)) return;
  }
}
