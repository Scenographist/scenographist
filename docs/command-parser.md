# Reading typed commands (#1391)

`shared/commands/parse.ts` reads one slash command into typed values. The browser uses it
for hints; the Worker must read the original text again and never trust the browser's result.
**Nothing calls it yet.** The registry (#1390) brings the commands, once their names are decided (#1413).

| Result | Meaning |
| --- | --- |
| `text` | Not a command. `//word` sends `/word` as text |
| `ok` | A command and its values, not yet checked against an account, scene or plan |
| `incomplete` | More is needed: a subcommand, an argument or a closing quote |
| `ask` | A number has no unit, or could be read two ways. Never guessed |
| `error` | Refused, with a reason code and, for a mistyped name, the nearest ones |

- Text that starts with one slash is never returned as a prompt, so a typo cannot start paid work.
- `@Name` is an object, `@take:3` and `@file:"plan.pdf"` name their kind, `#Name` is a viewpoint.
  A name with spaces needs quotes. The parser does not look anything up.
- Lengths use the reader in `shared/spatial-meaning.ts`, with the writer's language. Values are metres and seconds.
- An unknown flag is refused. No flag here confirms or overrides anything (#1393).
- `formatCommand` writes a command back as text that reads to the same values.

`shared/commands/parse-cases.ts` holds one table that the browser and Worker suites both run.
