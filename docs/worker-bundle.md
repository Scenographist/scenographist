# Worker bundle and boot check (#447)

A CPU-only bundle builds from real inputs and runs on one machine against the Worker in local emulation. No bundle has been stored, signed or run on a rented node, and none holds a GPU renderer or anything from NVIDIA.

## How it works

1. `native/cloud/bundle.ts` builds one tar file from a manifest that names every input by SHA-256. The caller supplies the mirror. A missing or altered input stops the build. The same manifest and inputs give the same bytes.
2. The bundle's own SHA-256 is its identity. The review prints it, the operator approves it, and the node reports it as `runtimeSha256`, which the scheduler matches when it leases work. The agent works it out again from the files on disk each time it starts, and does not start if a file was changed, added or removed.
3. `native/cloud/bootstrap.sh` downloads one object, checks its exact size and SHA-256, unpacks it and starts the agent. The agent enrols, so a refused bundle never reaches enrolment.

## Build the CPU bundle

`fill` is the only step that uses the network. It downloads one official Node build and six packages, and keeps each only if it has its pinned digest. `build` reads that folder alone.

```bash
node --import tsx native/cloud/bundle-pack.ts fill ./mirror
```

```bash
node --import tsx native/cloud/bundle-pack.ts build ./mirror ./bundle.tar local-check
```

Expected: the digest, size and file count. Running `build` again gives the same digest.

Measured on 24 December 2026: 134 MiB, of which Node is 120 MiB, in about 550 files. `components.json` inside it lists Node and each package with its version, digest and, for the packages, licence. `esbuild`'s install script is left out because it can download from a registry.

`native/cloud/bundle-pack.test.ts` builds the same bundle with the Node that runs the test, boots it through `bootstrap.sh`, enrols it and renders a still. In CI that copy lives for the length of the test and is never kept. A bundle for real nodes still waits for D10b.

An independent check on 25 December 2026 built it twice from separate downloads and folders, with the same bytes each time. [The record](evidence/worker-bundle/independent-rebuild.json) lists what was verified at source and what was not. It found four ways to run code from outside the bundle, or to read the host's files from a recipe. They are closed, and `native/cloud/bundle-independent.test.ts` covers them.

Later that day it was built twice more, from commit `d4cfa49a`, two new downloads and with no network during the build. Both copies had the same bytes: 134 MiB, 560 files ([record](evidence/worker-bundle/second-rebuild.json)). The digest differs from the first check because the source and the label differ.

## Install it

Unpack the bundle as one user and run the agent as another, ordinary user who cannot write to that folder. The agent checks the files only when it starts. `bin/agent` drops every setting it does not know, so set nothing else in its environment and expect it to have effect.

## Review before approval

`native/cloud/bundle-review.ts` decides whether a bundle may be approved. It rebuilds the tar from its own manifest and requires the same bytes, refuses links, repeated names and anything after the end, looks for secrets and hosted registries, and checks an Ed25519 signature against a list of trusted keys. A bundle with any finding stays in quarantine. Findings name the file and the kind of problem, never the value.

**The list of trusted keys is empty.** No release key exists, so no bundle can pass until the owner decides who holds one (D12). The tests use throwaway keys made in the test process. The secret check matches known patterns and can miss a secret in another form. It is not a malware scan.

Two files mention a registry only in help text: this Node binary and esbuild's `lib/main.js`. They were read by hand and are exempt from the registry check by their exact digest. Any other version is checked again.

The control plane keeps its own list of approved digests in `fleet_releases` (local fixture only). A node enrols and gets work only for a digest on it, and withdrawing one ends its running leases. Approving a digest there does not yet require a passed review.

## Signing a release (D12)

**Not in use.** Do this only after the owner records D12 and D10b. No agent makes, holds or sees a release key, and none exists. The tests below use keys that live for one test.

Three people or roles: the **builder**, the **holder** of the key, and someone who can **revoke** it. The builder should not be the holder.

**Once, to set up the key**

1. The holder makes an Ed25519 key on a hardware token or an offline machine. The private key never leaves it.
2. The holder exports the public key and reads its SHA-256 to a second person by voice or in person, so that a swapped file is noticed.
3. Print the entry for the trusted list. The tool refuses a private key and any other kind of key.

   ```bash
   node --import tsx native/cloud/bundle-sign.ts key release-2027a public.pem
   ```

4. Add that entry to `TRUSTED_KEYS` in `native/cloud/bundle-review.ts` in a pull request that the owner reviews.

**For each bundle**

1. The builder builds it twice, from two separate downloads, and compares the digests.
2. Write the statement. It names the digest, size and source commit, and is refused for a bundle with any finding.

   ```bash
   node --import tsx native/cloud/bundle-sign.ts statement bundle.tar statement.json
   ```

3. The holder reads the statement, compares the digest with the builder's by another channel, and signs the file with their own tool. The result is 64 raw bytes.
4. Attach the signature, then review on a machine that did not build the bundle.

   ```bash
   node --import tsx native/cloud/bundle-sign.ts attach release-2027a statement.sig signature.json
   ```

   ```bash
   node --import tsx native/cloud/bundle-review.ts bundle.tar signature.json
   ```

5. Only after `"state": "approvable"`, approve the printed digest and enrol nodes as in [the runbook](gpu-runbooks.md#3-approve-a-bundle-and-enrol-a-node).

**If a key is lost or may be known to someone else**

1. Pause every pool.
2. Revoke the key in the control plane (`key.revoke`), as described below. This is what stops nodes.
3. Mark the key `revoked: true` in `TRUSTED_KEYS`. Do not remove the entry, or the reason is lost.
4. Make a new key, sign a new build and enrol again. The same bytes cannot return, because their digest was withdrawn.

**What `key.revoke` does.** Its target is the key's name. In one transaction it withdraws every release that only this key signed and gives their running jobs back. From then on the service refuses every call of a node that enrolled with such a release: heartbeat, renewal of its identity, inputs, uploads and results. The agent stops itself at its next refused call, or after 30 seconds without an answer. A key can be revoked before it was ever used, and revocation is final.

To change keys without stopping work, let the new key sign the current release as well (`approveSignedRelease` a second time), then revoke the old one. A release with one good signature left stays approved.

The control plane checks the signature itself when it approves, and remembers the key. The unsigned `release.approve` is for local trials and must not get a route.

`native/cloud/bundle-sign.test.ts` runs these steps with OpenSSL as the holder's tool: signing, a wrong signature, a revoked key, a second key, and withdrawal in the real Worker in local emulation. `worker/test/fleet-keys.test.ts` covers revocation with work running.

## What the digest covers

| Item | Covered |
| --- | --- |
| Every file in the bundle, its path and whether it is executable | Yes |
| The recorded boot image and driver names | Only the names |
| The boot image, kernel, GPU driver and firmware themselves | **No.** The provider controls them. |
| `bootstrap.sh`, its settings, and `sh`, `curl`, `tar` and `sha256sum` | **No.** They come from the launch request and the boot image. |

## Threat note

- **The digest a node reports is a self-report, not attestation.** It helps find drift and keep an inventory. A compromised node can report any digest.
- The start check finds damage and drift. It is part of the bundle, so it cannot stop someone who can write to the installed folder.
- The boot check stops a changed or truncated object in storage or in transit. It does not stop an attacker who can change the launch request, because that request carries the expected digest.
- Trust in the provider's host, boot image, guest agents and driver remains. It is residual risk for the owner to accept, not something this check removes.
- The download link grants access for its lifetime. The script reads it from the environment, removes it before starting the agent, passes it to `curl` through standard input and never prints it. Provider staff who can read a launch request can still see it.
- Redirects are not followed, so a link cannot send the node to another host.

## Waiting for owner decisions

| Decision | What it blocks |
| --- | --- |
| D10b | Whether hosted CI may build and hold the bundle |
| D24 | NVIDIA driver and runtime terms. No layer is stored before it. |
| D12 | Signing. The check exists, but no release key does, so nothing can be approved. |
| D17b | Storage budget and removal of old bundles |
| D5, then #446 | The GPU renderer inside the final bundle |

Also open: the owner's acceptance of Node's licences, which are now in the #441 register as unverified, a mirror held somewhere other than the builder's machine, and the size once a GPU renderer is inside.
