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
      commit is GitHub's test merge, so the PR head and base are named too.
      Files that a failed run never wrote are simply absent, so a failure's
      logs and partial records are still kept.
      In the staged .json and .log copies, the receiving directory's absolute
      path (Blender logs its throwaway user directory) becomes "<receiving>",
      and the checkout and home directories become "<checkout>" and "<home>";
      the manifest names the files rewritten.
  python stage_evidence.py verify <dir>
      Check that <dir> holds exactly the files manifest.json lists, with the
      same bytes, at allowlisted relative paths, and that no text file holds a
      home or temp directory path. Under GitHub Actions, also check that the
      manifest names this run's commit, run and PR head; a local run, with no
      Actions variables, accepts "run": null. Exits 1 and names each problem.
  python stage_evidence.py self-test
      Run stage and verify on synthetic files, and check that verify refuses
      a missing or foreign run, a path outside the allowlist, an edited
      allowlist and a leaked workspace path.
"""
import fnmatch
import hashlib
import datetime
import json
import os
import re
import tempfile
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
CONTRACT = "scenographist.receiving-evidence/v1"
PLACEHOLDER = "<receiving>"
# Other directories a runner path can start with, replaced after the receiving
# directory (longest first, so a path keeps its most specific name).
OTHER_ROOTS = (("<checkout>", lambda: Path.cwd()), ("<home>", lambda: Path.home()))
TEXT = (".json", ".log")
# A home or temp directory in a staged text file means a workspace path leaked.
LEAK = re.compile(r"(?<![\w.])(/home/|/tmp/|/root/|/Users/|[A-Za-z]:\\Users\\)")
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


def event_pr():
    """The pull request of this Actions event, or {} outside one."""
    event = os.environ.get("GITHUB_EVENT_PATH")
    if not event or not Path(event).is_file():
        return {}
    try:
        pr = json.loads(Path(event).read_text()).get("pull_request") or {}
    except (OSError, ValueError):
        return {}
    return pr if pr.get("head", {}).get("sha") else {}


def run_provenance():
    """The commit and run that produced the evidence, from the Actions environment."""
    run = {k: os.environ[v] for k, v in RUN_ENV.items() if os.environ.get(v)}
    if not run.get("sha"):
        return None
    # On a pull_request run, GITHUB_SHA is GitHub's test merge of the PR into
    # its base, not the PR's own head; name the head too, from the event.
    pr = event_pr()
    if pr:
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
    kept, left, rewritten = [], {}, []
    roots = [(str(src.resolve()).encode(), PLACEHOLDER.encode())]
    roots += [(str(get().resolve()).encode(), name.encode()) for name, get in OTHER_ROOTS]
    roots = sorted({r for r in roots if len(r[0]) > 1}, key=lambda r: -len(r[0]))
    for rel in files(src):
        if allowed(rel):
            (dst / rel).parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(src / rel, dst / rel)
            if rel.endswith(TEXT):
                text = (dst / rel).read_bytes()
                cleaned = text
                for path, name in roots:
                    cleaned = cleaned.replace(path, name)
                if cleaned != text:
                    (dst / rel).write_bytes(cleaned)
                    rewritten.append(rel)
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
        "contract": CONTRACT,
        "stagedAt": datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds"),
        "run": run_provenance(),
        "allow": ALLOW,
        "addon": addon(src),
        "receivers": receivers,
        "files": kept,
        "rewritten": {"placeholders": [PLACEHOLDER] + [n for n, _ in OTHER_ROOTS], "files": rewritten},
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


def identity_problems(run) -> list:
    """Under GitHub Actions, the manifest must name this run; locally, null is allowed."""
    sha = os.environ.get("GITHUB_SHA")
    if not sha:
        return []
    if not isinstance(run, dict):
        return ["no run identity: the manifest names no commit or run"]
    expect = {"sha": sha, "runId": os.environ.get("GITHUB_RUN_ID"), "repository": os.environ.get("GITHUB_REPOSITORY")}
    head = event_pr().get("head", {}).get("sha")
    if head:
        expect["headSha"] = head
    return [f"run identity: {k} is {run.get(k)!r}, this run has {v!r}" for k, v in expect.items() if v and run.get(k) != v]


def verify(root: Path) -> int:
    try:
        manifest = json.loads((root / MANIFEST).read_text())
    except (OSError, ValueError) as e:
        print(f"FAIL no readable {MANIFEST}: {e}")
        return 1
    problems = []
    if manifest.get("contract") != CONTRACT:
        problems.append(f"contract is {manifest.get('contract')!r}, not {CONTRACT}")
    if manifest.get("allow") != ALLOW:
        problems.append("allowlist in the manifest differs from this script's")
    if "run" not in manifest:
        problems.append("no run identity: the manifest has no run field")
    else:
        problems += identity_problems(manifest["run"])
    want = {f["path"]: f for f in manifest.get("files", [])}
    for p in sorted(want):
        if p.startswith("/") or "\\" in p or ".." in p.split("/") or not allowed(p):
            problems.append(f"not an allowed evidence path {p}")
    have = set(files(root)) - {MANIFEST}
    problems += [f"missing {p}" for p in sorted(set(want) - have)]
    problems += [f"not in the manifest {p}" for p in sorted(have - set(want))]
    matched = 0
    for p in sorted(set(want) & have):
        f = root / p
        if f.stat().st_size != want[p]["bytes"] or sha256(f) != want[p]["sha256"]:
            problems.append(f"changed {p}")
            continue
        matched += 1
        if p.endswith(TEXT) and LEAK.search(f.read_text(errors="replace")):
            problems.append(f"workspace path in {p}")
    for line in problems:
        print(f"FAIL {line}")
    run = manifest.get("run")
    if isinstance(run, dict):
        print(f"run: sha {run.get('sha')}, head {run.get('headSha', '-')}, run {run.get('runId')} attempt {run.get('runAttempt')}"
              + (" (matches this run)" if os.environ.get("GITHUB_SHA") and not identity_problems(run) else ""))
    else:
        print("run: null (staged outside GitHub Actions)")
    print(f"{matched} of {len(want)} manifest files match; {len(problems)} problem(s)")
    return 1 if problems else 0


def self_test() -> int:
    """Stage synthetic files, then check each refusal verify must make."""
    saved = {k: os.environ.pop(k, None) for k in ("GITHUB_SHA", "GITHUB_RUN_ID", "GITHUB_REPOSITORY", "GITHUB_EVENT_PATH")}
    failures = []
    try:
        with tempfile.TemporaryDirectory() as tmp:
            t = Path(tmp)
            src = t / "receiving"
            (src / "blenderdmx" / "readback").mkdir(parents=True)
            (src / "record.json").write_text('{"rows": []}\n')
            (src / "blenderdmx" / "readback" / "rig.log").write_text(
                f"read {src.resolve()}/blenderdmx/blender-user/x\nscript {Path.cwd().resolve()}/scripts/a.py\nprefs {Path.home().resolve()}/.config\n")
            (src / "blenderdmx" / "blender-user").mkdir()
            (src / "blenderdmx" / "blender-user" / "prefs.txt").write_text("left out\n")
            event = t / "event.json"
            event.write_text(json.dumps({"pull_request": {"number": 1, "head": {"sha": "h" * 40}, "base": {"sha": "b" * 40}}}))
            actions = {"GITHUB_SHA": "m" * 40, "GITHUB_RUN_ID": "7", "GITHUB_REPOSITORY": "o/r", "GITHUB_EVENT_PATH": str(event)}

            def check(name, expect_ok, dst, env=None):
                old = {k: os.environ.get(k) for k in actions}
                os.environ.update(env or {})
                for k in actions:
                    if not env or k not in env:
                        os.environ.pop(k, None)
                try:
                    print(f"-- {name}")
                    ok = verify(dst) == 0
                finally:
                    for k, v in old.items():
                        if v is None:
                            os.environ.pop(k, None)
                        else:
                            os.environ[k] = v
                if ok != expect_ok:
                    failures.append(name)

            def staged(name, env=None):
                dst = t / name
                os.environ.update(env or {})
                try:
                    stage(src, dst)
                finally:
                    for k in actions:
                        os.environ.pop(k, None)
                return dst

            local = staged("local")
            check("local stage, local verify: accepted", True, local)
            log = (local / "blenderdmx/readback/rig.log").read_text()
            if LEAK.search(log) or not all(n in log for n in ("<receiving>/blenderdmx", "<checkout>/scripts", "<home>/.config")):
                failures.append(f"workspace paths not replaced in the staged log: {log!r}")
            check("local stage verified under Actions: refused (no run identity)", False, local, actions)

            ci = staged("ci", actions)
            check("Actions stage, same run: accepted", True, ci, actions)
            check("Actions stage, another commit: refused", False, ci, {**actions, "GITHUB_SHA": "n" * 40})
            other = t / "event2.json"
            other.write_text(json.dumps({"pull_request": {"head": {"sha": "g" * 40}}}))
            check("Actions stage, another PR head: refused", False, ci, {**actions, "GITHUB_EVENT_PATH": str(other)})

            def edit_manifest(name, change):
                dst = staged(name)
                m = json.loads((dst / MANIFEST).read_text())
                change(m, dst)
                (dst / MANIFEST).write_text(json.dumps(m))
                return dst

            check("manifest without a run field: refused", False, edit_manifest("norun", lambda m, d: m.pop("run")))

            def foreign(m, d):
                f = d / "blenderdmx/blender-user/prefs.txt"
                f.parent.mkdir(parents=True)
                f.write_text("left out\n")
                m["files"].append({"path": "blenderdmx/blender-user/prefs.txt", "bytes": f.stat().st_size, "sha256": sha256(f)})
            check("listed file outside the allowlist: refused", False, edit_manifest("foreign", foreign))

            def escape(m, d):
                m["files"][0]["path"] = "../record.json"
            check("path leaving the evidence directory: refused", False, edit_manifest("escape", escape))
            check("edited allowlist: refused", False, edit_manifest("allow", lambda m, d: m["allow"].append("**")))

            def leak(m, d):
                f = d / "record.json"
                f.write_text('{"rows": [], "cwd": "/home/runner/work/x"}\n')
                for e in m["files"]:
                    if e["path"] == "record.json":
                        e.update(bytes=f.stat().st_size, sha256=sha256(f))
            check("workspace path in a text file: refused", False, edit_manifest("leak", leak))
    finally:
        for k, v in saved.items():
            if v is not None:
                os.environ[k] = v
    print(f"self-test: {'FAIL ' + ', '.join(failures) if failures else 'all cases as expected'}")
    return 1 if failures else 0


if __name__ == "__main__":
    if len(sys.argv) == 4 and sys.argv[1] == "stage":
        sys.exit(stage(Path(sys.argv[2]), Path(sys.argv[3])))
    if len(sys.argv) == 3 and sys.argv[1] == "verify":
        sys.exit(verify(Path(sys.argv[2])))
    if len(sys.argv) == 2 and sys.argv[1] == "self-test":
        sys.exit(self_test())
    sys.exit(__doc__)
