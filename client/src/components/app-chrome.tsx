import { useEffect, useState } from "react";
import { CircleCheck, WifiOff } from "lucide-react";

/** Browser-local clock; since #149 it is shown in More › Account. */
export function AppClock() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => { const timer = window.setInterval(() => setNow(new Date()), 1000); return () => window.clearInterval(timer); }, []);
  return <time className="text-xs tabular-nums text-muted-foreground whitespace-nowrap" dateTime={now.toISOString()} aria-label="Local time">{new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit", second: "2-digit", timeZoneName: "short" }).format(now)}</time>;
}

/** The browser's connection, as text plus a mark (#149): never colour alone. */
export function useConnection() {
  const [online, setOnline] = useState(() => (typeof navigator === "undefined" ? true : navigator.onLine !== false));
  const [recovered, setRecovered] = useState(false);
  useEffect(() => {
    const up = () => { setOnline(true); setRecovered(true); };
    const down = () => { setOnline(false); setRecovered(false); };
    window.addEventListener("online", up);
    window.addEventListener("offline", down);
    return () => { window.removeEventListener("online", up); window.removeEventListener("offline", down); };
  }, []);
  return { online, recovered };
}

export function WorkspaceStatus() {
  const { online, recovered } = useConnection();
  return (
    <footer aria-label="Workspace status" className="flex items-center justify-between gap-3 border-t bg-card px-4 py-1 text-xs text-muted-foreground shrink-0">
      <span role="status" data-testid="connection-status" className="flex items-center gap-1.5">
        {online ? <CircleCheck className="h-3 w-3" aria-hidden /> : <WifiOff className="h-3 w-3" aria-hidden />}
        {online ? (recovered ? "Signed in · back online" : "Signed in") : "Offline · this page stays open; reconnect to save"}
      </span>
      <span>Scene coordinates · m · Y up</span>
    </footer>
  );
}
