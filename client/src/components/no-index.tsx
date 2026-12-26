import { useEffect } from "react";

/**
 * Asks search engines not to list the page it is rendered on, for as long as
 * it is mounted. Used on shared review links, which show a client's work.
 */
export function NoIndex() {
  useEffect(() => {
    const meta = document.createElement("meta");
    meta.name = "robots";
    meta.content = "noindex, nofollow";
    document.head.appendChild(meta);
    return () => meta.remove();
  }, []);
  return null;
}
