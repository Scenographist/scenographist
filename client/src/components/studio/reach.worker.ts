// Checks what can be reached (#1228) off the main thread: a large game level takes seconds.
import "@shared/registrations";
import { reachReport } from "@shared/lens/games/navigation";

self.onmessage = (e: MessageEvent<Parameters<typeof reachReport>[0]>) => (self as unknown as Worker).postMessage(reachReport(e.data));
