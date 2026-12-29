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
  const shapes = [
    "a.", "a-", "a%", "a", "a/", "a@", "a / ", " ", "%41", "@a.", "token=", "%2520/ a", "https://example.com/",
    // Addresses in any alphabet, and IPv6.
    "é", "e\u0301.", "é@", "é@é.", "%C3%A9", "%40é.", `${"é".repeat(150)}@ `, `${"%40é.".repeat(38)} `,
    ":", "::", "1:", "a::", "1:2:3:4:5:6:7:", "::1.2.", "::1 ", "fe80::1%", "%3A", "1%3A", "a%253A%253A", "[1;", "_1::",
    // A name and password in a web address.
    "://", "://a:", "://a:b@", `://${"a".repeat(190)}:`,
    // An email name with apostrophes.
    "'", "é'", "o'[redacted]",
    // The longest runs that are still read.
    `${"1:".repeat(99)} `, `${"a%3A".repeat(49)} `, `${"o'".repeat(99)} `,
  ];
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
