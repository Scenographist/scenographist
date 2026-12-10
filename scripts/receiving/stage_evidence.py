"""Stage the receiving-blender evidence for upload, and verify it afterwards.

The receiving-blender job writes its working files under one directory: the
BlenderDMX clone, the add-on archive and the throwaway Blender user directory,
next to the inputs, readbacks and records. Only the inputs, readbacks, logs and
records are needed to reproduce a verdict. The add-on is pinned by tag and
commit, and is rebuilt from them.

  python stage_evidence.py stage <receiving dir> <evidence dir>
      Copy the allowlisted files into <evidence dir>, and write manifest.json
      with each file's size and SHA-256. The manifest also gives the pinned
      add-on (tag, commit, archive SHA-256), what was left out, the time it
      was staged, and the commit and run that produced it (from the GitHub
      Actions environment; null when run locally). On a pull request run the
      commit is GitHub's test merge, so the PR head and base are named too. Files that
      a failed run never wrote are simply absent, so a failure's logs and
      partial records are still kept.
  python stage_evidence.py verify <dir>
      Check that <dir> holds exactly the files manifest.json lists, with the
      same bytes. Exits 1 and names each missing, extra or changed file.
"""
import fnmatch
import hashlib
import datetime
import json
import os
import shutil
import sys
from pathlib import Path

# Paths relative to the receiving dir. Each pattern matches the whole path
# (fnmatch: "*" also crosses "/").
ALLOW = [
    "record.json",  # run.sh: verdict for Blender 4.0.2 and 5.3.1
    "blender4-*.json",  # run.sh: per-file readbacks
    "blender5-*.json",
    "blenderdmx/blenderdmx.json",  # run_blenderdmx.sh: verdict
    "blenderdmx/mvr/*.mvr",  # inputs as imported
    "blenderdmx/mvr/*.scene.json",
    "blenderdmx/readback/*.json",  # BlenderDMX readbacks
    "blenderdmx/readback/*.log",  # per-rig Blender output, kept for failures
]
ADDON = "blenderdmx/blender_dmx-*.zip"
CLONE = "blenderdmx/blender-dmx"
MANIFEST = "manifest.json"
# Set by GitHub Actions in every step; absent in a local run, where "run" is null.
RUN_ENV = {
    "repository": "GITHUB_REPOSITORY",
    "sha": "GITHUB_SHA",
    "ref": "GITHUB_REF",
    "workflow": "GITHUB_WORKFLOW",
    "job": "GITHUB_JOB",
    "runId": "GITHUB_RUN_ID",
    "runAttempt": "GITHUB_RUN_ATTEMPT",
    "runnerOs": "RUNNER_OS",
}


def run_provenance():
    """The commit and run that produced the evidence, from the Actions environment."""
    run = {k: os.environ[v] for k, v in RUN_ENV.items() if os.environ.get(v)}
    if not run.get("sha"):
        return None
    # On a pull_request run, GITHUB_SHA is GitHub's test merge of the PR into
    # its base, not the PR's own head; name the head too, from the event.
    event = os.environ.get("GITHUB_EVENT_PATH")
    if event and Path(event).is_file():
        try:
            pr = json.loads(Path(event).read_text()).get("pull_request") or {}
        except (OSError, ValueError):
            pr = {}
        if pr.get("head", {}).get("sha"):
            run["headSha"] = pr["head"]["sha"]
            run["baseSha"] = pr.get("base", {}).get("sha")
            run["pullRequest"] = pr.get("number")
    if run.get("repository") and run.get("runId"):
        run["url"] = f"https://github.com/{run['repository']}/actions/runs/{run['runId']}"
    return run


def sha256(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def files(root: Path):
    return sorted(p.relative_to(root).as_posix() for p in root.rglob("*") if p.is_file())


def allowed(rel: str) -> bool:
    return any(fnmatch.fnmatchcase(rel, pattern) for pattern in ALLOW)


def addon(src: Path):
    """The pinned add-on, as run_blenderdmx.sh fetched it, or None."""
    archives = sorted(src.glob(ADDON))
    head = src / CLONE / ".git" / "HEAD"
    if not archives and not head.exists():
        return None
    out = {"repository": "https://github.com/open-stage/blender-dmx"}
    if archives:
        a = archives[0]
        out["tag"] = a.stem.removeprefix("blender_dmx-")
        out["archive"] = {"name": a.name, "bytes": a.stat().st_size, "sha256": sha256(a)}
    if head.exists():
        out["commit"] = head.read_text().strip()
    out["rebuild"] = "git -C <clone> archive --format=zip <commit> (scripts/receiving/run_blenderdmx.sh)"
    return out


def stage(src: Path, dst: Path) -> int:
    if dst.exists():
        shutil.rmtree(dst)
    dst.mkdir(parents=True)
    kept, left = [], {}
    for rel in files(src):
        if allowed(rel):
            (dst / rel).parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(src / rel, dst / rel)
            kept.append({"path": rel, "bytes": (dst / rel).stat().st_size, "sha256": sha256(dst / rel)})
        else:
            parts = rel.split("/")
            group = "/".join(parts[:2]) if parts[0] == "blenderdmx" and len(parts) > 2 else rel
            g = left.setdefault(group, {"files": 0, "bytes": 0})
            g["files"] += 1
            g["bytes"] += (src / rel).stat().st_size
    receivers = {}
    for rel, key in (("blenderdmx/blenderdmx.json", "blenderdmx"), ("record.json", "blender")):
        try:
            record = json.loads((src / rel).read_text())
        except (OSError, ValueError):
            continue
        if key == "blenderdmx":
            receivers[key] = record.get("receiver")
        else:  # check_blender.py: one row per tool, version and file
            seen = {}
            for r in record.get("rows", []) if isinstance(record.get("rows"), list) else []:
                if isinstance(r, dict):
                    row = {k: r.get(k) for k in ("tool", "version", "build")}
                    seen[json.dumps(row, sort_keys=True)] = row
            receivers[key] = [seen[k] for k in sorted(seen)]
    manifest = {
        "contract": "scenographist.receiving-evidence/v1",
        "stagedAt": datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds"),
        "run": run_provenance(),
        "allow": ALLOW,
        "addon": addon(src),
        "receivers": receivers,
        "files": kept,
        "totals": {"files": len(kept), "bytes": sum(f["bytes"] for f in kept)},
        "leftOut": left,
    }
    (dst / MANIFEST).write_text(json.dumps(manifest, indent=1) + "\n")
    out = sum(g["files"] for g in left.values())
    print(f"staged {len(kept)} files ({manifest['totals']['bytes']} bytes); left out {out}: "
          + ", ".join(f"{k} ({v['files']})" for k, v in sorted(left.items())))
    if not kept:
        print("no evidence files were written", file=sys.stderr)
        return 1
    return 0


def verify(root: Path) -> int:
    manifest = json.loads((root / MANIFEST).read_text())
    want = {f["path"]: f for f in manifest["files"]}
    have = set(files(root)) - {MANIFEST}
    problems = [f"missing {p}" for p in sorted(set(want) - have)]
    problems += [f"not in the manifest {p}" for p in sorted(have - set(want))]
    for p in sorted(set(want) & have):
        f = root / p
        if f.stat().st_size != want[p]["bytes"] or sha256(f) != want[p]["sha256"]:
            problems.append(f"changed {p}")
    for line in problems:
        print(f"FAIL {line}")
    print(f"{len(want) - len([x for x in problems if not x.startswith('not')])} of {len(want)} manifest files match; "
          f"{len(problems)} problem(s)")
    return 1 if problems else 0


if __name__ == "__main__":
    if len(sys.argv) == 4 and sys.argv[1] == "stage":
        sys.exit(stage(Path(sys.argv[2]), Path(sys.argv[3])))
    if len(sys.argv) == 3 and sys.argv[1] == "verify":
        sys.exit(verify(Path(sys.argv[2])))
    sys.exit(__doc__)
