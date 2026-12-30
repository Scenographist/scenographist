import type { RefObject } from "react";
import { flushSync } from "react-dom";
import { Button } from "@/components/ui/button";

/** Shows the rest of a list. The button then goes away, so focus moves to the first new row's first control. */
export function ShowMore({ count, list, onShow }: { count: number; list: RefObject<HTMLUListElement>; onShow: () => void }) {
  if (count <= 0) return null;
  const show = () => {
    const before = list.current?.children.length ?? 0;
    flushSync(onShow);
    list.current?.children[before]?.querySelector<HTMLElement>("a, button")?.focus();
  };
  return <Button variant="outline" className="min-h-11" onClick={show}>Show {count} more</Button>;
}
