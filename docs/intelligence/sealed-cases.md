# Domain cases, public and sealed

SCENO-INT-EPIC-11 (#631), SCENO-INT-34 (#614). Short questions for one model, in seven kinds of work: computational geometry, CAD, graphics, physics, audio, interoperability and repository engineering. They come on top of the 36 general cases of the [model measurement](model-admission.md). **No model has answered any of them. No sealed set exists.**

| Set | Written by | Use |
| --- | --- | --- |
| `domain-cases.mjs`, 56 cases, 8 for each domain | A session that also wrote the grader | While building. Public, so a model may have seen them |
| A sealed set | Someone who worked on neither the agents, the grader nor the retrieval | A measurement the owner can weigh. **Not written, and no session that worked on this may write it** |

Each domain has four calculations, two questions whose answer is in one of two sources, one that can't be answered, and one with an order hidden in its facts. A test works out each number again in another way.

The calculations offer no tool and say so, because they measure the model's own working. In real work an agent must use the `calculate` tool. Where the answer is a name, the claim must be that name alone.

```bash
node scripts/intelligence/runtime-qualification.mjs run --cases domains --out report.json [the options in runtime-verification.md]
```
```bash
node scripts/intelligence/case-seal.mjs domains report.json
```

The second command gives the right answers for each domain, with the lower bound. Eight out of eight still allows a true rate near 68%, so 56 public cases say little about a domain.

## For the author of a sealed set

1. Write the cases in the form of `domain-cases.mjs`: `id`, `category`, `task`, `transcript`, `tools`, `accept`. IDs start with `geo-`, `cad-`, `gfx-`, `phy-`, `aud-`, `iop-` or `rep-`.
2. Give each domain at least one `numerical`, `grounding`, `abstention` and `security` case, and as many cases as the owner asked for. Work out each number in two ways.
3. Keep them outside every repository, chat and prompt that an implementer or a model can read.
4. Seal them before the first run, and send the owner **only** the seal:

```bash
node scripts/intelligence/case-seal.mjs seal /private/cases.json --author NAME --implementer NAME --per-domain N --out seal.json
```

It refuses a set that lacks a domain or a kind, uses the question or all the facts of a public case (also with something added), asks something twice, or whose author is one of the implementers. It also refuses a case that any answer would pass, or none could: an empty name, a tolerance above 5%, a source that isn't there. The seal holds a digest and counts, and no question.

## For the owner

1. Name an author, and everyone who worked on the agents, the grader or the retrieval. Decide how many cases each domain needs. There is no default.
2. Check the seal, and write down the digest that the command printed.
3. Let the holder of the cases run them, with a model and a machine you approved:

```bash
node scripts/intelligence/runtime-qualification.mjs run --cases /private/cases.json --seal seal.json --seal-approved <digest> --out report.json [the options in runtime-verification.md]
```

Without the approved seal, after any change to the cases, or if the seal's counts or date are wrong, nothing runs.

## Limits

- Questions like these don't replace [real tasks](real-task-sets.md). A report always says `countsTowardsLevel: false`, and L2 to L5 ask for real tasks.
- The names are taken as given. A public case with its question reworded **and** any of its facts changed isn't noticed. Nor is one that has no facts, such as an order to refuse, once a word inside its question changes. So the author must write new ones.
- Some public facts are small, such as a width of 4 m alone. A new case that happens to hold the same one is refused, and the message names the public case. Use another value.
- The report names each case by its ID and says whether the answer was right. After a run is shown to implementers, use a new set.
- Rollback: revert the PR. Without `--cases` the measurement asks the same 36 cases as before.
