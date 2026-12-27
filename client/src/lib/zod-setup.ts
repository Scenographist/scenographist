import { z } from "zod";

// The page's content policy (client/public/_headers) forbids building code from text. Zod
// tries it once and falls back; this skips the attempt, which browsers log as a violation.
// Imported first: Zod decides when the first schema is made.
z.config({ jitless: true });
