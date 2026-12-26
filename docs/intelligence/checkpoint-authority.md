# Checkpoint authority (SCENO-INT-31, #611)

Each local store has a checkpoint that names the state it must hold, so an older copy put back is refused. If the checkpoint is a file beside the stores, one restore puts both back and nothing is noticed. The authority closes that gap: it keeps the checkpoints under **another operating system account** and only ever adds to them.

**Status: tested, not installed.** Nobody has created the account or installed it on a real machine. That is the operator's step.

| Module | Runs as | What it does |
| --- | --- | --- |
| `scripts/intelligence/checkpoint-authority.mjs` | Its own account | Holds the marks. Answers one request and ends. No service, network, key or package |
| `scripts/intelligence/checkpoint-client.mjs` | The supervisor | Asks it, and remembers the newest entry it has seen |

Every mark is a new numbered file that includes the digest of the one before. A write must follow the newest entry, so of two writers one is refused. The last 1,000 are kept for each store.

## What each restore looks like

| Put back to an older copy | Result |
| --- | --- |
| A store | `store-restored` |
| A store and everything else the supervisor can write | `store-restored` |
| The same, from more than 1,000 marks ago (about 500 changes) | `seen-too-old` |
| The authority's directory, or an empty one in its place | `authority-restored` |
| The authority's directory, which then went on from there | `authority-restored` |
| **The whole machine** | Nothing on it can tell. The owner's list can: see below |

## Installing it

The operator does this once. The program is one file. The supervisor's account must not be able to change it, its directory or Node.

```bash
sudo useradd --system --shell /usr/sbin/nologin sceno-checkpoint
```

```bash
sudo install -d -m 700 -o sceno-checkpoint /var/lib/sceno-checkpoint
```

```bash
sudo install -D -m 644 -o root scripts/intelligence/checkpoint-authority.mjs /opt/sceno/checkpoint-authority.mjs
```

Then allow the supervisor's account exactly one command, with `sudo visudo -f /etc/sudoers.d/sceno-checkpoint`:

```
supervisor ALL=(sceno-checkpoint) NOPASSWD: /usr/bin/node /opt/sceno/checkpoint-authority.mjs request /var/lib/sceno-checkpoint
```

Leave the `env_reset` setting of `sudo` on, which is its default. Otherwise the caller could make Node load other code. The supervisor's account must have no other `sudo` rights.

```js
new Supervisor({ ..., authority: new CheckpointAuthority({ command: ['/usr/bin/sudo', '-n', '-u', 'sceno-checkpoint',
  '/usr/bin/node', '/opt/sceno/checkpoint-authority.mjs', 'request', '/var/lib/sceno-checkpoint'] }) });
```

The supervisor refuses an authority that runs as its own account. It also refuses to change between file checkpoints and an authority: start with new directories.

## The owner's list

A disk image or a virtual machine snapshot puts everything back, the authority included. Only something kept elsewhere can show that. Print the newest entries now and then, and keep the output off the machine:

```bash
sudo -u sceno-checkpoint /usr/bin/node /opt/sceno/checkpoint-authority.mjs heads /var/lib/sceno-checkpoint > heads.json
```

After any restore, and before starting a supervisor, compare it:

```bash
sudo -u sceno-checkpoint /usr/bin/node /opt/sceno/checkpoint-authority.mjs check /var/lib/sceno-checkpoint < heads.json
```

Exit code 0 means the machine is not older than the list. It says nothing about changes made after the list was printed. `seen-too-old` means more than 1,000 changes have passed and the list can't be checked.

## When it refuses

After `seen-too-old`, restore the newest copy of the supervisor's files. The authority itself is fine.

There is no reset command. After `authority-restored`, find out what was restored, then restore the newest copy. If there is none, start with new directories. Approvals already used and knowledge withdrawn since the older copy are otherwise forgotten.

## What it does not protect against

- **Code that runs as the supervisor.** It may ask the authority to name any state as current. The authority finds restores. It is not a judge of what the supervisor writes.
- **An administrator**, who can change both sides.
- **Losing the authority's directory**, which stops every store. Back it up, and expect `authority-restored` if that backup is old.
- **Speed.** Each question starts a program, about 50 ms here. A change to a store asks three.

## Checks and removal

```bash
node --test scripts/intelligence/checkpoint-authority.test.mjs
```

One test uses a second real account, through `sudo` or as root, and is skipped where there is none. `SUPERVISOR_KILLS=60` runs the interrupted-write tests for longer.

To remove it, leave out `authority`, use new directories and revert the commit.
