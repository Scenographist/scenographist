import { expect, it } from "vitest";
import { parseCases, sampleSpecs } from "@shared/commands/parse-cases";
import { parseCommand } from "@shared/commands/parse";

// The same table as worker/test/command-parse.test.ts: both sides read a command alike (#1391).
it.each(parseCases)("reads a command as the Worker does: %s", (text, reading, locale) => {
  expect(parseCommand(text, sampleSpecs, locale)).toEqual(reading);
});
