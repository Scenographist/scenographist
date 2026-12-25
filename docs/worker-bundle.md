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

## Install it

Unpack the bundle as one user and run the agent as another, ordinary user who cannot write to that folder. The agent checks the files only when it starts. `bin/agent` drops every setting it does not know, so set nothing else in its environment and expect it to have effect.

## Review before approval

`native/cloud/bundle-review.ts` decides whether a bundle may be approved. It rebuilds the tar from its own manifest and requires the same bytes, refuses links, repeated names and anything after the end, looks for secrets and hosted registries, and checks an Ed25519 signature against a list of trusted keys. A bundle with any finding stays in quarantine. Findings name the file and the kind of problem, never the value.

**The list of trusted keys is empty.** No release key exists, so no bundle can pass until the owner decides who holds one (D12). The tests use throwaway keys made in the test process. The secret check matches known patterns and can miss a secret in another form. It is not a malware scan.

Two files mention a registry only in help text: this Node binary and esbuild's `lib/main.js`. They were read by hand and are exempt from the registry check by their exact digest. Any other version is checked again.

The control plane keeps its own list of approved digests in `fleet_releases` (local fixture only). A node enrols and gets work only for a digest on it, and withdrawing one ends its running leases. Approving a digest there does not yet require a passed review.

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
