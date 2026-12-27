import { useLayoutEffect, useRef, type ReactNode } from "react";

export type Region = { left: number; top: number; right: number; bottom: number };

/** The marked area. Dashed outside, solid inside, so it reads on any picture without relying on colour. */
export const Mark = ({ region }: { region: Region }) => (
  <span aria-hidden="true" data-testid="source-mark" className="absolute border-2 border-primary outline-dashed outline-2 outline-background"
    style={{ left: `${region.left * 100}%`, top: `${region.top * 100}%`,
      width: `${(region.right - region.left) * 100}%`, height: `${(region.bottom - region.top) * 100}%` }} />
);

/** Classes of the picture or page inside a sheet, fitted or enlarged. */
export const sheetSize = (near: boolean) => `block ${near ? "w-full max-w-none" : "max-h-[64dvh] max-w-full"}`;

/** The frame an original is shown in. `drawn` changes when what it holds changes size. */
export function Sheet({ label, near, region, drawn, children }: {
  label: string;
  near: boolean;
  /** Absent while the marked place is not on show. */
  region?: Region;
  drawn: unknown;
  children: ReactNode;
}) {
  const frame = useRef<HTMLDivElement>(null);
  // Enlarged, the picture is wider than its frame: bring the marked area to the middle.
  useLayoutEffect(() => {
    const el = frame.current;
    if (!el) return;
    el.scrollLeft = region ? (region.left + region.right) / 2 * el.scrollWidth - el.clientWidth / 2 : 0;
    el.scrollTop = region ? (region.top + region.bottom) / 2 * el.scrollHeight - el.clientHeight / 2 : 0;
  }, [near, region, drawn]);
  return (
    // Focusable, so the arrow keys move an enlarged picture.
    <div ref={frame} tabIndex={0} role="region" aria-label={label}
      className="max-h-[66dvh] overflow-auto border bg-muted focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring">
      <div className={`relative ${near ? "w-[max(1200px,200%)]" : "mx-auto w-fit max-w-full"}`}>
        {children}
        {region && <Mark region={region} />}
      </div>
    </div>
  );
}
