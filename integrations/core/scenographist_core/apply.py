"""Carries out a plan through an editor's adapter, in an order that leaves the person's work alone.

An adapter has these calls and no rules of its own:

    observe()                      [{"id", "fields"}] for every object that carries an id of this scene
    bring(package, ids)            import those objects from the package; {id: handle}
    discard(handles)               delete imported objects that are not needed
    add(id, handle, content)       keep an imported object as id
    update(id, handle, content, fields)   change only those fields; handle is None when no import is needed
    remove(id)                     delete an object
    stamp(id, digest)              write the take's digest on the object
    save(ledger)                   store the ledger in the file or project
"""
from . import Refused
from .plan import LEDGER, make_plan, same, settle

# Fields an editor can only take from the package's files.
FROM_FILES = {"material", "geometry", "model", "collision"}


def plan_for(package, adapter, ledger, only=None):
    objects = {k: v for k, v in package.objects.items() if only is None or k in only}
    return make_plan(ledger, package.source, package.digest, objects, adapter.observe())


def apply_plan(package, adapter, ledger, plan, choices=None, remove=(), accept_status=False, only=None):
    """Applies the plan and returns the settled rows. `remove` holds ids the person agreed to delete."""
    if plan != plan_for(package, adapter, ledger, only):
        raise Refused("Something changed here since the list was made. Check the package again.")
    rows = settle(plan, choices or {}, accept_status)
    gone = {key for key, row in rows.items() if row["action"] == "removed_upstream"}
    if set(remove) - gone:
        raise Refused("Only objects that are no longer in the take can be removed.")
    changing = {k: r for k, r in rows.items() if r["action"] in ("add", "update")}
    wanted = [k for k, r in changing.items() if r["action"] == "add" or FROM_FILES & set(r["apply"])]
    # Everything that can fail comes before the first change to an object that is already here.
    handles = adapter.bring(package, wanted) if wanted else {}
    if set(handles) != set(wanted):
        adapter.discard(list(handles.values()))
        missing = sorted(set(wanted) - set(handles))
        raise Refused(f"The editor did not import {len(missing)} of {len(wanted)} objects ({', '.join(missing[:5])}). Nothing was changed.")
    for key, row in changing.items():
        if row["action"] == "add":
            adapter.add(key, handles[key], package.objects[key])
        else:
            adapter.update(key, handles.get(key), package.objects[key], row["apply"])
    for key in remove:
        adapter.remove(key)
    after = _next(package, ledger, rows, set(remove), {o["id"]: o["fields"] for o in adapter.observe()})
    for key, record in after["objects"].items():
        if key in rows and record["digest"] == package.digest and rows[key]["reason"] != "deleted_here":
            adapter.stamp(key, package.digest)
    adapter.save(after)
    return rows


def _next(package, ledger, rows, removed, now):
    objects = {}
    for key, row in rows.items():
        old = (ledger or {}).get("objects", {}).get(key)
        if key in removed:
            continue
        if row["action"] == "conflict" or row["action"] == "removed_upstream":
            if old:  # Still held, or only proposed: the next check must find it again.
                objects[key] = {**old, "gone": True} if row["action"] == "removed_upstream" else old
            continue
        marks = dict(old["marks"]) if old else {}
        for field, value in now.get(key, {}).items():
            # A kept edit keeps its old mark, so it is still seen as an edit next time.
            both = field in row["upstream"] and field in row["local"] and same(field, value, package.objects[key][field])
            if both or row["action"] == "add" or field in row["apply"]:
                marks[field] = value
        objects[key] = {"was": package.objects[key], "marks": marks, "digest": package.digest}
    return {"format": LEDGER, "sceneId": package.source["sceneId"], "revision": package.source["revision"],
            "digest": package.digest, "kind": package.kind, "objects": objects}


def held(ledger):
    """Ids that still wait for a choice: their record is from an earlier take."""
    return sorted(k for k, r in ledger["objects"].items() if r["digest"] != ledger["digest"] and not r.get("gone"))
