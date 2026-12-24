# What losing a node costs (#450)

An agent was killed at four points of a job, and another node took the job over. The recipe is a CPU fixture with four steps of one second.

| Killed after | Recipe time lost | Until the recipe runs again |
|---|---|---|
| Inputs checked | 0 s | 30.2 s |
| Half the recipe | 2.2 s | 28.3 s |
| Outputs written | 4.2 s | 25.8 s |
| Outputs uploaded | 4.2 s | 26.1 s |

Measured on 24 December 2026, one run, on one 4-processor machine with the real Worker in local emulation. Every job finished on its second attempt.

- **The wait is the lease.** A lease lasts 30 seconds and is renewed about every 10, so a job starts again 20 to 30 seconds after its node disappears.
- **A recipe starts again from its inputs.** The loss is all the work done so far, so a long recipe should be split. A shot already is: it loses one frame.
- **These numbers do not decide on interruptible rental.** They leave out the time to start a new machine and load a GPU renderer. Nothing here ran on a GPU or a rented node.

To repeat it (about three minutes):

```bash
node --import tsx native/agent/testing/interruption-record.ts
```
