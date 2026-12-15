# Native-cell transport and resource lifecycle

`shared/native-cells/manifest.ts` and `client/src/lib/native-cell-loader.ts`
provide the independent transport/resource portion of #383. They do not yet
mount a native world in Studio, publish an admitted asset or replace the
historical splat/point path. #379 composition and #374 full-fidelity admission
must be integrated before that release claim.

## Contract and ownership

Version1 manifests declare a project, world/revision, metres/Y-up/right-handed
frame, bounded cells, stable object summaries, private asset keys, byte lengths
and SHA-256. Object summaries remain available while detail is unloaded.
Points belong to half-open cells. Spanning objects keep one ID referenced by
every intersected cell. Missing/duplicate references, overlapping cells,
incorrect summary membership, non-finite bounds and URL/traversal locators fail.

The loader fixes its project scope at construction. `readAuthorized` must
perform real caller/project/asset authorization **before returning bytes**.
A digest is integrity, never access permission. There is no global cache or
cross-project reuse. Changing accounts requires disposal and a new scoped
instance. Replacing a world revision invalidates old resources and callbacks.
The current authenticated `/api/assets/*` route enforces owner namespaces;
it does not by itself prove #374's project-scoped released-version contract.
No fake adapter is substituted for that missing authority.

The manifest is a transport-side producer contract, not a competing frozen
publication schema. Native poses, instance overrides and admitted version
references must come from the agreed composition/take contract. Never derive
an instance pose from its summary bounds or infer release from a valid hash.

## Lifecycle and budgets

Selection validates its full payload budget before replacing the current
usable view. Per-digest cell reference counts retain shared resources until
no selected cell needs them. Concurrent reads are bounded1–8; payload
reservations include ready data and obsolete reads that are still running.
Cancellation does not pretend an uncooperative reader has already ended.
A read adapter must honor AbortSignal and settle when its transport stops.

Length and SHA-256 are checked before decoding. Generation, desired membership
and entry identity are checked again after async hashing/decoding. A resource
that finishes after removal/revision change is disposed, never attached.
Obsolete queued reads never start. Eviction/re-entry works; disposal is
idempotent and one failing disposer does not prevent remaining cleanup.
Controlled retry leaves usable summaries and other ready assets intact.
Transport/decoder exception text is not displayed, avoiding signed-URL or
other private-detail leakage in notices.

`settled()` concerns the current desired view. It does not claim an obsolete
uncooperative transport has finished; `activeRequests`/reservations expose
that remaining work. Closed loaders refuse further selection or replacement.

Counters are delivered complete **GLB payload bytes**, declared resident and
in-flight payload reservations, and actual read-port concurrency. They are
not HTTP wire bytes, decoded heap memory, GPU memory, frame times or device
measurements. Byte/concurrency caps are configurable test/engineering limits,
not adopted field-device performance budgets.

## Reproducible fixture and evidence

```sh
npm run test:client -- client/src/lib/native-cell-loader.test.ts client/src/components/studio/world-renderer.test.ts --maxWorkers=2
node --import tsx scripts/native-cells/fixture.ts /tmp/cell-transition.json
```

`tests/fixtures/native-cells/transition.ts` builds valid GLBs from the existing
Scenographist layout writer, with deterministic unused BIN padding to exact
10/20/30KiB lengths. Common10KiB + A-only20KiB + B-only30KiB gives60KiB over
A→B; this interprets the issue's A/B-only figures as exclusive payloads.
Both the current parser and independent Khronos/Three decode validate IDs,
bounds and geometry. No original-provider or C1-admission proof is inferred.

Committed readback: `docs/native-cells/2026-12-15-port-transition.json`.
Actual read-port fixture:61,440bytes,3reads,2peak requests,40,960peak reserved
bytes; shared mesh read once,36triangles decoded,3GLBs validated,each final
resource disposed once. Transport is a synthetic project-authorized port;
there is no HTTP, WebGL viewport or field hardware in this receipt.

Tests also cover bad length/digest, explicit retry, stale reads/decodes,
manifest replacement, invalid scope/keys, budget refusal, cancellation,
re-entry, retained summaries, secret-safe notices and cleanup failures.
Existing world-renderer regressions pass unchanged.

## Remaining acceptance

Wire the agreed admitted native composition into the real world renderer and
outliner, retaining native instance transforms/overrides. Exercise real
project-authorized R2 reads and context loss/network interruption there.
Compare eager/streamed actual viewport bytes/first editable frame/resident
assets on desktop and nominated field hardware under #147/#157. A port
fixture or software decode does not satisfy those missing observations.
