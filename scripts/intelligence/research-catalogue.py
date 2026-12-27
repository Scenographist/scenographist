"""Offline provenance crosswalk for the Scenographist research wave archives."""
import argparse
import csv
import hashlib
import io
import json
import os
from pathlib import Path
import re
import stat
import sys
import tempfile
import zipfile
import zlib

SCHEMA = "sceno.intelligence.research-crosswalk/v1"
ARCHIVE_LIMIT = 64 * 1024**2
MEMBER_LIMIT = 4 * 1024**2
REPORT_LIMIT = 32 * 1024**2
RESOURCE = re.compile(r"SCENO-CHATGPT2-LOCAL-INTEL-[0-9]{3}")
EVIDENCE = re.compile(r"E[0-9]{3}:?")
PREFIX = "SCENO-CHATGPT2-LOCAL-INTEL-"
DENIED = {"retrieval": "denied", "evaluation": "denied", "repair-guidance": "denied", "training": "denied"}

# Explicitly selected TSV sources. Other members, including scripts and reports,
# are never extracted or interpreted as program instructions.
SOURCES = {
    1: (("SCENO-CHATGPT2-LOCAL-INTEL-Resources.tsv", "original"),
        ("SCENO-CHATGPT2-LOCAL-INTEL-Evidence.tsv", "evidence")),
    2: (("resources_new.tsv", "original"), ("resources_updated.tsv", "revision"), ("evidence.tsv", "evidence")),
    3: (("resources_new.tsv", "original"), ("resources_updated.tsv", "damaged"), ("evidence.tsv", "evidence")),
    4: (("wave03_resources_corrected.tsv", "revision"), ("wave03_resource_correction_log.tsv", "resource-correction"),
        ("wave03_evidence_corrected.tsv", "evidence-corrected"), ("wave03_evidence_correction_log.tsv", "evidence-correction"),
        ("resources_new.tsv", "original"), ("resources_updated.tsv", "revision"), ("evidence.tsv", "evidence")),
    5: (("historical_resources_semantically_corrected.tsv", "revision"), ("resources_new.tsv", "original"),
        ("resources_updated.tsv", "revision"), ("semantic_resource_correction_log.tsv", "resource-correction"),
        ("historical_evidence_association_review.tsv", "association"), ("evidence.tsv", "evidence")),
    6: (("historical_resources_corrected.tsv", "revision"), ("resources_new.tsv", "original"),
        ("resources_updated.tsv", "revision"), ("semantic_correction_log.tsv", "resource-correction"),
        ("historical_evidence_reconciliation.tsv", "association"), ("evidence.tsv", "evidence")),
    7: (("consolidated_historical_resources.tsv", "revision"), ("recovered_resources_normalized.tsv", "revision"),
        ("resources_new.tsv", "original"), ("resources_updated.tsv", "revision"),
        ("semantic_correction_log.tsv", "resource-correction"), ("historical_evidence_reconciliation.tsv", "association"),
        ("evidence.tsv", "evidence")),
}


class Refused(ValueError):
    """An input could not be reconciled without making an assumption."""


def canonical(value):
    return json.dumps(value, sort_keys=True, ensure_ascii=False, allow_nan=False, separators=(",", ":")).encode("utf-8")


def sha(bytes_):
    return hashlib.sha256(bytes_).hexdigest()


def read_regular(path, maximum):
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd, "rb") as source:
        info = os.fstat(source.fileno())
        if not stat.S_ISREG(info.st_mode) or info.st_size > maximum:
            raise Refused("source is not a bounded regular file")
        data = source.read(maximum + 1)
        if len(data) != info.st_size:
            raise Refused("source changed while reading")
        return data


def parse_member(zipped, name, kind):
    info = zipped.getinfo(name)
    mode = info.external_attr >> 16
    if info.is_dir() or stat.S_ISLNK(mode) or info.file_size > MEMBER_LIMIT:
        raise Refused("TSV member is not a bounded regular file")
    with zipped.open(info) as opened:
        raw = opened.read(MEMBER_LIMIT + 1)
    if len(raw) != info.file_size:
        raise Refused("TSV member length mismatch")
    reader = csv.reader(io.StringIO(raw.decode("utf-8-sig"), newline=""), delimiter="\t", strict=True)
    header = next(reader, [])
    if not header or len(set(header)) != len(header) or any(not col for col in header):
        raise Refused("ambiguous TSV header")
    rows = []
    for cells in reader:
        if len(rows) >= 2_000:
            raise Refused("TSV row limit exceeded")
        line = reader.line_num
        if not cells:
            continue
        if len(cells) != len(header) and kind != "damaged":
            raise Refused("unexpected TSV row shape")
        rows.append((line, cells))
    return raw, header, rows


def interpret(kind, row):
    """Read only explicit foreign keys; URLs and row order never identify a resource."""
    entry = row.get("Entry ID")
    evidence_id = row.get("Historical evidence ID") or row.get("Corrected evidence ID")
    resource_id = row.get("Resource Entry ID") or row.get("Corrected Entry ID") or row.get("Corrected resource ID")
    if kind in {"original", "revision", "resource-correction"}:
        resource_id = resource_id or entry
    elif kind in {"evidence", "evidence-corrected"}:
        if entry and EVIDENCE.fullmatch(entry):
            evidence_id = entry
        elif entry and RESOURCE.fullmatch(entry):
            resource_id = resource_id or entry
    return (resource_id if resource_id and RESOURCE.fullmatch(resource_id) else None, evidence_id)


def reconcile(directory, ids=None):
    files = []
    sources = {}
    records = []
    entries = {}
    evidence_by_id = {}
    for wave, members in SOURCES.items():
        archive = directory / f"SCENO-CHATGPT2-LOCAL-INTEL-Wave{wave:02d}-Bundle.zip"
        data = read_regular(archive, ARCHIVE_LIMIT)
        archive_digest = sha(data)
        files.append({"wave": wave, "name": archive.name, "sha256": archive_digest})
        with zipfile.ZipFile(io.BytesIO(data)) as zipped:
            names = zipped.namelist()
            if len(names) > 256 or len(set(names)) != len(names):
                raise Refused("ambiguous archive")
            for name, kind in members:
                raw, header, rows = parse_member(zipped, name, kind)
                member_id = f"{wave:02d}/{name}"
                sources[member_id] = {"archiveSha256": archive_digest, "sha256": sha(raw), "header": header, "kind": kind}
                for line, cells in rows:
                    locator = f"{member_id}:{line}"
                    row = dict(zip(header, cells)) if len(header) == len(cells) and kind != "damaged" else {}
                    resource_id, evidence_id = interpret(kind, row)
                    if kind == "original" and not resource_id:
                        raise Refused(f"no catalogue ID in the original row {locator}")
                    item = {"source": member_id, "line": line, "rowDigest": sha(canonical(cells)), "cells": cells,
                            "originalId": cells[0], "resourceId": resource_id, "evidenceId": evidence_id}
                    records.append(item)
                    if resource_id:
                        entry = entries.setdefault(resource_id, {"original": None, "latest": None, "history": []})
                        entry["history"].append(locator)
                        if kind == "original":
                            if entry["original"] is not None:
                                raise Refused("duplicate original catalogue ID")
                            entry["original"] = locator
                        if kind in {"original", "revision"}:
                            entry["latest"] = locator
                    if evidence_id and EVIDENCE.fullmatch(evidence_id):
                        evidence_by_id.setdefault(evidence_id.rstrip(":"), []).append(item)

    # Preserve the issue's 140-ID catalogue and append later source IDs without renumbering.
    expected = {f"{PREFIX}{n:03d}" for n in range(1, 141)}
    originals = {rid for rid, item in entries.items() if item["original"] is not None}
    if not expected <= originals:
        raise Refused("missing original catalogue IDs")
    if ids is not None and len(originals) != ids:
        raise Refused(f"{len(originals)} original catalogue IDs, expected {ids}")

    for item in records:
        kind = sources[item["source"]]["kind"]
        if kind not in {"evidence", "evidence-corrected", "evidence-correction", "association"}:
            continue
        key = item["evidenceId"]
        # An explicit evidence-ID association can be inherited from a correction
        # only when all observed explicit links agree and the resource exists.
        associated = evidence_by_id.get(key.rstrip(":"), []) if key and EVIDENCE.fullmatch(key) else []
        candidates = sorted({r["resourceId"] for r in [item, *associated] if r["resourceId"]})
        item["associationCandidates"] = candidates
        if len(candidates) == 1 and candidates[0] in originals:
            item["association"] = "source-asserted"
            item["linkedResourceId"] = candidates[0]
        else:
            item["association"] = "conflicting" if len(candidates) > 1 else "unresolved"
            item["linkedResourceId"] = None

    catalogue = [
        {"id": rid, **item, "status": "staged", "rightsVerification": "unverified", "effectiveRights": DENIED}
        for rid, item in sorted(entries.items()) if rid in originals
    ]
    orphans = sorted(set(entries) - originals)
    counts = {
        "archives": len(files), "tables": len(sources), "sourceRows": len(records),
        "catalogueIds": len(catalogue), "baselineIds": len(expected),
        "laterIds": len(catalogue) - len(expected), "unmatchedResourceReferences": len(orphans),
        "evidenceRows": sum("association" in item for item in records),
        "sourceAsserted": sum(item.get("association") == "source-asserted" for item in records),
        "conflicting": sum(item.get("association") == "conflicting" for item in records),
        "unresolved": sum(item.get("association") == "unresolved" for item in records),
        "admitted": 0, "independentlyRightsVerified": 0,
    }
    body = {"schema": SCHEMA, "archives": files, "sources": sources, "catalogue": catalogue,
            "records": records, "unmatchedResourceIds": orphans, "status": counts}
    return {**body, "digest": sha(canonical(body))}


def access_request(directory):
    """Which of the seven archives still have to be asked for. Names and digests only; no row is read."""
    out = []
    for wave, members in SOURCES.items():
        name = f"SCENO-CHATGPT2-LOCAL-INTEL-Wave{wave:02d}-Bundle.zip"
        needed = [member for member, _ in members]
        item = {"archive": name, "state": "missing", "sha256": None, "membersMissing": needed}
        try:
            data = read_regular(directory / name, ARCHIVE_LIMIT)
        except FileNotFoundError:
            out.append(item)
            continue
        except (OSError, Refused):
            out.append({**item, "state": "unreadable"})
            continue
        item["sha256"] = sha(data)
        try:
            with zipfile.ZipFile(io.BytesIO(data)) as zipped:
                # What the import would refuse is no table to rely on: encrypted, empty or too large.
                names = [info.filename for info in zipped.infolist() if not info.flag_bits & 1 and 0 < info.file_size <= MEMBER_LIMIT]
        except (zipfile.BadZipFile, NotImplementedError, UnicodeError, RuntimeError, ValueError):
            out.append({**item, "state": "unreadable"})
            continue
        absent = [member for member in needed if names.count(member) != 1]
        out.append({**item, "state": "incomplete" if absent else "present", "membersMissing": absent})
    return out


def store_once(path, data):
    if len(data) > REPORT_LIMIT:
        raise Refused("report exceeds local readback limit")
    with tempfile.TemporaryDirectory(prefix=".research-", dir=path.parent) as staging:
        temporary = Path(staging) / "report.json"
        with temporary.open("xb") as out:
            out.write(data)
            out.flush()
            os.fsync(out.fileno())
        temporary.chmod(0o600)
        try:
            os.link(temporary, path)
        except FileExistsError:
            if read_regular(path, REPORT_LIMIT) != data:
                raise Refused("output already names different bytes")
        fd = os.open(path.parent, os.O_RDONLY)
        try:
            os.fsync(fd)
        finally:
            os.close(fd)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", required=True, type=Path, help="directory of trusted local wave archives")
    target = parser.add_mutually_exclusive_group(required=True)
    target.add_argument("--out", type=Path, help="new private staging report")
    target.add_argument("--verify", type=Path, help="compare a report with a fresh reconciliation")
    target.add_argument("--request", action="store_true", help="list the archives that are missing, and read no row")
    parser.add_argument("--ids", type=int, help="refuse any other number of original catalogue IDs")
    opts = parser.parse_args()
    if opts.request:
        wanted = access_request(opts.source)
        print(canonical({"schema": "sceno.intelligence.research-access-request/v1", "archives": wanted}).decode("utf-8"))
        return 0 if all(item["state"] == "present" for item in wanted) else 1
    try:
        report = reconcile(opts.source, opts.ids)
        canonical_bytes = canonical(report) + b"\n"
        if opts.verify:
            if read_regular(opts.verify, REPORT_LIMIT) != canonical_bytes:
                raise Refused("report does not match source readback")
        else:
            store_once(opts.out, canonical_bytes)
        print(canonical({"schema": SCHEMA, "status": report["status"]}).decode("utf-8"))
    except Refused as error:
        print(f"reconciliation refused: {error}", file=sys.stderr)
        return 2
    except (OSError, zipfile.BadZipFile, KeyError, RuntimeError, UnicodeError, csv.Error, zlib.error, EOFError):
        print("reconciliation refused: unavailable or invalid source", file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":
    sys.exit(main())
