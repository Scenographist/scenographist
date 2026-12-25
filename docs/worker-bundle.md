# Worker bundle and boot check (#447)

Offline part only. No bundle has been built from real inputs, stored, signed or run on a rented node.

## How it works

1. `native/cloud/bundle.ts` builds one tar file from a manifest that names every input by SHA-256. The caller supplies the mirror. A missing or altered input stops the build. The same manifest and inputs give the same bytes.
2. The bundle's own SHA-256 is its identity. It is the value to publish as `runtimeSha256`, which the scheduler already matches when it leases work.
3. `native/cloud/bootstrap.sh` downloads one object, checks its exact size and SHA-256, unpacks it and starts the agent. The agent enrols, so a refused bundle never reaches enrolment.

## What the digest covers

| Item | Covered |
| --- | --- |
| Every file in the bundle, its path and whether it is executable | Yes |
| The recorded boot image and driver names | Only the names |
| The boot image, kernel, GPU driver and firmware themselves | **No.** The provider controls them. |
| `bootstrap.sh`, its settings, and `sh`, `curl`, `tar` and `sha256sum` | **No.** They come from the launch request and the boot image. |

## Threat note

- **The digest a node reports is a self-report, not attestation.** It helps find drift and keep an inventory. A compromised node can report any digest.
- The boot check stops a changed or truncated object in storage or in transit. It does not stop an attacker who can change the launch request, because that request carries the expected digest.
- Trust in the provider's host, boot image, guest agents and driver remains. It is residual risk for the owner to accept, not something this check removes.
- The download link grants access for its lifetime. The script reads it from the environment, removes it before starting the agent, passes it to `curl` through standard input and never prints it. Provider staff who can read a launch request can still see it.
- Redirects are not followed, so a link cannot send the node to another host.

## Waiting for owner decisions

| Decision | What it blocks |
| --- | --- |
| D10b | Whether hosted CI may build and hold the bundle |
| D24 | NVIDIA driver and runtime terms. No layer is stored before it. |
| D12 | Signing. Nothing here creates or uses a signing key. |
| D17b | Storage budget and removal of old bundles |
| D5, then #446 | The GPU renderer inside the final bundle |

Also open: filling the mirror, a measured bundle size, a passing #441 check for every component, and publishing the digest in the format #381 reads.
