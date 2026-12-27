/**
 * The Worker redacts browser error reports before logging them
 * (worker/lib/error-log.ts). The redaction patterns slow down sharply on long
 * text without spaces, and any signed-in caller chooses the text, so the
 * largest report must stay cheap. Timed here because this suite has a real
 * clock; the Worker test runtime's clock stands still while code runs.
 */
import { describe, expect, it } from "vitest";
import { CLIENT_ERROR_BODY_BYTES, CLIENT_ERROR_LIMITS } from "@shared/client-error";
import { assetFileNames, safeStack, safeText } from "../../../worker/lib/error-log";

describe("redacting the largest error report", () => {
  const shapes = ["a.", "a-", "a%", "a", "a/", "a@", "a / ", " ", "%41", "@a.", "token=", "%2520/ a", "https://example.com/"];
  const ownFiles = assetFileNames("https://example.com");

  it.each(shapes)("stays quick on a body-sized run of %j", (shape) => {
    const text = shape.repeat(Math.ceil(CLIENT_ERROR_BODY_BYTES / shape.length));
    const started = performance.now();
    safeStack(text, CLIENT_ERROR_LIMITS.stack, ownFiles);
    safeText(text, CLIENT_ERROR_LIMITS.message, ownFiles);
    // Before the scan was bounded these took 0.6 to 2 seconds.
    expect(performance.now() - started).toBeLessThan(300);
  });
});
