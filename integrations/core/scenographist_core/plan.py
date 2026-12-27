"""What a re-import would do, worked out before anything is touched.

Three things are compared for each object id: `was`, what the last import brought; `take`, what this
package holds; and `now`, what the editor holds. The ledger is the record of the last import:

    {"format", "sceneId", "revision", "digest", "kind", "objects": {id: {"was", "marks", "digest"}}}

`marks` is what the editor itself reported right after that import, so a value the editor stores in its
own way (Bench.001 for a second Bench) is not read as somebody's edit.

The Unity package holds the same rules in C#. Both read the same cases: PlanVectors.json.
"""
from . import Refused, frames
from .canonical import canonical_json

LEDGER = "scenographist.import-ledger/1"
FIELDS = ("name", "position_m", "rotation_deg", "size_m", "material", "geometry", "model", "collision")
CHOICES = ("mine", "theirs")


def _near(a, b):
    """Colour and finish, which editors also keep in 32 bits."""
    if isinstance(a, list) and isinstance(b, list):
        return len(a) == len(b) and all(map(_near, a, b))
    number = lambda v: isinstance(v, (int, float)) and not isinstance(v, bool)
    return abs(a - b) <= 1e-5 if number(a) and number(b) else a == b


def same(field, a, b):
    """Equal, or apart only by 32-bit rounding. The limits are those of shared/export/external-return.ts."""
    if isinstance(a, dict) and isinstance(b, dict) and set(a) == set(b):
        if field == "rotation_deg":
            return frames.same_turn(a, b)
        if field in ("position_m", "size_m"):
            return all(abs(a[k] - b[k]) <= max(1e-6, abs(b[k]) * 4e-7) for k in b)
        if field == "material":
            return a["id"] == b["id"] and _near(a["look"], b["look"])
    return canonical_json(a) == canonical_json(b)


def _status(ledger, source, digest):
    if not ledger:
        return "first"
    if ledger["sceneId"] != source["sceneId"]:
        return "other_scene"
    if ledger["revision"] != source["revision"]:
        return "older" if source["revision"] < ledger["revision"] else "newer"
    return "same" if ledger["digest"] == digest else "same_revision_differs"


def make_plan(ledger, source, digest, objects, observed):
    """`observed` is one {"id", "fields"} for each object in the editor that carries an id of this scene.

    `status` says how the package relates to the last import. other_scene can never be applied. older and
    same_revision_differs are applied only when the person says so. Each row has one action:

      add, update, unchanged   as they say; `apply` names the fields that would change
      edited_locally           the editor's own change is kept, and nothing upstream touches it
      removed_upstream         no longer in the take (or hidden there); removal is only proposed
      conflict                 held: nothing on the object changes until a person chooses
    """
    status, was = _status(ledger, source, digest), (ledger or {}).get("objects", {})
    if status == "other_scene":
        return {"status": status, "rows": []}
    here = {}
    for item in observed:
        here.setdefault(item["id"], []).append(item["fields"])
    rows = []
    for key in sorted(set(was) | set(objects) | set(here)):
        record, take, copies = was.get(key), objects.get(key), here.get(key, [])
        if take is None and not record:
            continue  # An id this take and the last import both lack is not ours to judge.
        if take is None and not copies:
            continue  # Gone on both sides.
        rows.append({"id": key, "action": "unchanged", "reason": None, "local": [], "upstream": [], "apply": [],
                     "conflicts": [], **_row(record, take, copies)})
    return {"status": status, "rows": rows}


def _row(record, take, copies):
    if len(copies) > 1:
        return {"action": "conflict", "reason": "duplicate_id"}
    if record is None:
        if not copies:
            return {"action": "add", "apply": list(FIELDS)}
        return {"action": "conflict", "reason": "no_import_record", "conflicts": list(FIELDS)}
    upstream = [f for f in FIELDS if take is not None and not same(f, take[f], record["was"][f])]
    if not copies:
        return {"action": "conflict" if upstream else "edited_locally", "reason": "deleted_here", "upstream": upstream}
    now, marks = copies[0], record["marks"]
    local = [f for f in FIELDS if f in now and not same(f, now[f], marks.get(f, record["was"][f]))]
    if take is None:
        return {"action": "removed_upstream", "local": local, "reason": "edited_here" if local else None}
    # Both sides may have made the same change, as when an edit made here was accepted in Studio.
    agreed = [f for f in upstream if f in local and same(f, now[f], take[f])]
    conflicts = [f for f in upstream if f in local and f not in agreed]
    out = {"local": local, "upstream": upstream, "conflicts": conflicts}
    if conflicts:
        return {**out, "action": "conflict", "reason": "changed_on_both_sides"}
    apply = [f for f in upstream if f not in local]
    return {**out, "apply": apply, "action": "update" if apply else "edited_locally" if set(local) - set(agreed) else "unchanged"}


def settle(plan, choices, accept_status=False):
    """The person's answers written into the plan. Raises before anything is touched if one is not possible.

    "theirs" takes the package's value for everything changed here. "mine" keeps the editor's. A conflict
    with no answer stays held.
    """
    if plan["status"] == "other_scene":
        raise Refused("This package is from another scene. Import it into a new file or collection.")
    if plan["status"] in ("older", "same_revision_differs") and not accept_status:
        raise Refused("This package is older than the one already imported." if plan["status"] == "older"
                      else "This package has the same scene revision as the one already imported, but different contents.")
    rows = {row["id"]: dict(row) for row in plan["rows"]}
    for key, choice in choices.items():
        row = rows.get(key)
        if choice not in CHOICES or not row or row["action"] not in ("conflict", "edited_locally", "update"):
            raise Refused(f"There is nothing to choose for {key}.")
        if row["reason"] == "duplicate_id":
            raise Refused(f"Two objects here carry the id {key}. Delete the copy, or clear its id, then try again.")
        if choice == "mine":
            if row["reason"] == "no_import_record":
                raise Refused(f"There is no record of what was imported for {key}. Take the package's version, or clear its id.")
            if row["reason"] != "deleted_here":
                row["apply"] = [f for f in row["upstream"] if f not in row["local"]]
            row["action"] = "update" if row["apply"] else "edited_locally"
        elif row["reason"] == "deleted_here":
            row.update(action="add", reason=None, apply=list(FIELDS))
        else:
            fields = {*row["upstream"], *row["local"], *row["conflicts"]}
            row.update(action="update", reason=None, apply=[f for f in FIELDS if f in fields])
        row["conflicts"] = []
        rows[key] = row
    return rows
