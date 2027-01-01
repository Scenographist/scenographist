# Scenographist research reconciliation and admission status

SCENO-INT-33 (#613) tracks the original catalogue independently from candidate knowledge use. The readback below used the seven local Scenographist engineering intelligence wave bundles. It read their structured TSV members without following resource URLs. The repository contains the tooling and synthetic tests. Keep reports from the original bundles in a private owner-controlled directory because they preserve historical source rows verbatim.

## Current admission status

| Count | Result |
| --- | ---: |
| Original IDs in the issue's baseline | 140 of 140 |
| Later original IDs in local bundles | 22 |
| Total staged original IDs | 162 |
| Selected tables across seven archives | 34 |
| Preserved source rows | 1,507 |
| Historical evidence or association rows | 429 |
| Evidence rows with a source-asserted catalogue link | 364 |
| Evidence rows with conflicting explicit associations | 0 |
| Unresolved evidence rows | 65 |
| Resource IDs referenced without an original catalogue record | 20 |
| Independently rights-verified rows | 0 |
| Admitted research items | 0 |

A source-asserted link identifies an association named by the historical source or its explicit correction. This establishes a crosswalk, not that the evidence supports the claim. Keep unresolved rows with their original locators and hashes. The missing 29 rows noted by the consolidated Wave 07 table are present in the earlier original-resource files. The crosswalk uses those originals and retains the shorter later consolidation as a separate source.

Each row retains the archive SHA-256, member SHA-256 through its source reference, TSV record locator, raw cells and record digest. Each catalogue ID points to both its original row and latest supplied resource revision, with a history of explicit references. IDs keep their original spelling. The importer retains malformed historical rows as raw provenance and preserves their explicit correction tables separately. It uses explicit resource and evidence identifiers for joins. An evidence URL or coincident row position does not settle an association.

Licence and rights text stays attached to the historical source as a claim. The staged record denies retrieval, evaluation, repair guidance and training. Moving to any permitted use requires a separate reviewer to verify purpose-specific rights against an authoritative source and issue a current signed admission on a supported evidence record. The crosswalk is not an admission record.

## Second import, 29 December 2026

The owner had the import run again on the seven original archives, by an assistant that took no part in the first import or in writing the tool. This is its report, passed on by the owner. No session that works on this repository has opened the archives or the output.

- The tool was `research-catalogue.py` at `cd0d05f8`, SHA-256 `1ec6732e18d2a56a5c1a0e33be593829418bd1501ee97e9a08e8e5fd843da873`.
- The import with `--ids 162` and the `--verify` run after it both ended with exit code 0.
- Every count in the table above came out the same. IDs run from 001 to 162 with no gap and no duplicate.
- The 20 IDs without an original row are 176 to 195. The archives have no original for them, and no row that the import reads uses 163 to 175.
- The digest inside the report is `fc729801f329853d6b5c55f506020fe11ba12f332d583c8b8cc7c8e944ec3571`. It covers the digest of each archive. The first import's digest was not recorded, so the two can be compared by their counts only. A later import can be compared with this digest.

The run confirms the counts. It settles none of the 65 unresolved rows, verifies no rights and admits nothing.

## L0–L5 working tracker

This tracker maps L0–L5 to the phases in the local implementation-readiness roadmap v5. Status reflects repository evidence and the private readback above. The numbering is a tracking convention; it does not approve a promotion or pilot. The owner's qualification thresholds use the same labels with other meanings: see [qualification-levels.md](qualification-levels.md).

| Level | Phase | Evidence and remaining gate |
| --- | --- | --- |
| L0 | Data recovery | Original IDs preserved and private crosswalk read back. Resolve 65 evidence rows and review actual purpose-specific rights. |
| L1 | Measurement baseline | Repository CI receipts and independent domain oracles exist. Freeze the model/runtime and qualify the hidden evaluation set before comparing candidates. See #583, #609 and #618. |
| L2 | Retrieval-first pilot | Static commit index and independent admission exist. The local signed-generation implementation is under #604. A corpus with verified retrieval rights and an accepted retrieval evaluation are still required. See #603 and #615. |
| L3 | Verified memory and skills | Repository memory and sealed-evaluation modules exist as offline components. An independently reviewed end-to-end promotion and revocation exercise on an eligible corpus is still required. See #612. |
| L4 | Tool and curriculum layer | Repository specialist fixtures exist. Qualification against reviewed tasks and an independently accepted competency rubric remains open. |
| L5 | Adaptation feasibility | Held. Rights verification, clean-data checks, reproducible comparison and a measured residual gap must precede a feasibility decision. No training or model acquisition occurred. |

## Reproduce locally

Use Python 3 and the seven approved local archives named `SCENO-CHATGPT2-LOCAL-INTEL-Wave01-Bundle.zip` through `Wave07`. Only the selected TSV members are read.

```sh
python3 -I scripts/intelligence/research-catalogue.py --source /path/to/local/bundles --out /path/to/private/catalogue.json --ids 162
python3 -I scripts/intelligence/research-catalogue.py --source /path/to/local/bundles --verify /path/to/private/catalogue.json --ids 162
node --test scripts/intelligence/research-catalogue.test.mjs
```

Identical import returns the same bytes and counts. A changed source requires a new output path. A conflicting existing report is refused. Roll back by using a previously verified report with its original source archives; this has no effect on admission or active generations. An original row whose ID can't be read is refused by its place in the source, and `--ids` refuses any other number of originals. It counts them, so compare the later IDs with the earlier report. A revision row with a misspelled ID is kept as it is, but it is missing from that ID's history. Both checks are newer than the first readback; the second import below ran with them. Evidence is joined by its ID across all archives, so an ID used for two different things would share one link. Missing originals, malformed input outside the recorded legacy case and ambiguous archives fail before publication. Independent rights review and resolution of remaining historical associations stay open.

[resource-register.md](resource-register.md) lists missing archives and makes one record per resource from this import.
