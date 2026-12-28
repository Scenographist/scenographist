# Keeping World API files (#1111)

The World API ends on 8 January 2027 and its file links end on 28 February 2027.
Worlds made today are copied into our storage when they finish. An older scene may
still hold a provider link, and that world stops loading when the links end.

**Nothing has been copied from the provider.** The copy needs the owner's approval of
the storage and a check of the terms that apply to the account
([providers.md](providers.md#world-labs-world-api)). Everything below was tested with
synthetic worlds and a synthetic provider only.

## The dry run

`GET /api/admin/world-copies` (super admin) reads every scene with a world and checks
that each file of ours is really in the bucket. It contacts nobody and writes nothing.
It returns counts, the storage approved and used, a digest of the plan, and every world
that is not simply stored, with its owner:

| Verdict | Meaning | What to do |
| --- | --- | --- |
| `eligible` | At the provider, made by a finished run of this owner | Copy it |
| `lost` | The splat is missing from our storage, or the provider answered 404 or 410 | Tell the owner; a scan can replace it |
| `scene-deleted` | In Recently deleted | Restore the scene first |
| `still-running` | Being generated | Wait |
| `no-run-on-record` | No finished run of this owner made it, so nothing says it may be copied | A person decides |
| `by-hand` | Another host, an unknown format, no splat, or a mesh of ours that is missing | A person looks |

No link is returned, because its query can hold a signature.

## The copy

1. The owner approves an amount of storage. Set `WORLD_COPY_MAX_BYTES` to it. Unset, or
   not a positive whole number, the copy answers 503 and fetches nothing.
2. Read the dry run.
3. `POST /api/admin/world-copies` with `{ "digest": "<from the dry run>", "worlds": 1, "reason": "…" }`.
   At most five worlds at a time. If anything changed since the dry run it answers 409.
4. The answer holds the result for each world and the next plan. Repeat with its digest.

For each world:

- Only `worldlabs.ai` and its subdomains are contacted, also after a redirect. No key is sent.
- The SHA-256 of the bytes received must equal that of the stored file, and the splat or
  GLB must be readable. Otherwise the file is removed and the world stays as it was.
- A receipt is written beside each file: owner, scene, world, digest, size, time, and the
  provider's host and status. The start is recorded in the admin audit first.
- The scene changes in one operation, and only when the splat is stored and every other
  file is stored or confirmed gone. If the owner changed the world meanwhile, theirs stays.
- Running again fetches nothing twice. A world that failed goes to the back of the queue.

## After 8 January 2027 (UTC)

From that date a new world or a retry is refused with `provider_ended`, before anything is
written, quoted or sent. `/api/capabilities` says "World generation has ended. You can
still add a scan of your own.", and the World panel then offers only the scan upload.
Finished worlds keep showing. A run already started may still be read back.
**The owner still has to confirm that this is what the panel should offer.** The date is
`endsOn` in `worker/services/providers.ts`.

## Limits

- An expired link (401 or 403) counts as `failed`, not `lost`: the account may still be able
  to export the file until the API ends. This tool never calls the API.
- Saved takes and versions are not searched. Restoring one with a provider link is refused.
- The storage limit counts files this tool stored that a scene still uses.
- A file over 100 MB, or over 8 MB without a stated size, is refused.

## Undoing it

Unset `WORLD_COPY_MAX_BYTES` to stop. The provider's link is not kept in the receipt, so
keep the database export of the dry run until the copies are checked. Copied files are in
the owner's own folder.
