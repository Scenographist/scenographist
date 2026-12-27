"""One import from file to report, without any window. It is also what a qualification run calls.

    from scenographist_unreal import session
    run = session.open_pack("pack.zip", "receipt.json")
    print(run.report())
    run.apply(choices={"obj_chair": "mine"}, remove=["obj_old"])
"""
import unreal

from scenographist_core import Refused, apply, package as packages

from .adapter import Adapter

NOT_CARRIED = "Not carried: lights, cameras, cues, sound, navigation and spawn points."


class Session:
    def __init__(self, package):
        if package.target != "ue5":
            raise Refused("This pack was made for another engine. Export it again for Unreal Engine 5.")
        self.package, self.adapter = package, Adapter(package.source["sceneId"])
        # A door or window that cuts its wall draws nothing. Unreal gets the hole, not an actor.
        self.drawn = {k for k, o in package.objects.items() if o["geometry"]}
        self.check()

    def check(self):
        self.plan = apply.plan_for(self.package, self.adapter, self.adapter.ledger(), self.drawn)

    def rows(self):
        return [r for r in self.plan["rows"] if r["action"] != "unchanged"]

    def report(self):
        counts = {}
        for row in self.plan["rows"]:
            counts[row["action"]] = counts.get(row["action"], 0) + 1
        lines = [f"{self.package.source['take']}, revision {self.package.source['revision']}: {self.plan['status'].replace('_', ' ')}"]
        lines += [f"{action.replace('_', ' ')}: {n}" for action, n in sorted(counts.items())]
        lines += [f"  {r['id']}: {r['action'].replace('_', ' ')} {', '.join(r['conflicts'] or r['apply'] or r['local'])}".rstrip() for r in self.rows()[:50]]
        return "\n".join([*lines, NOT_CARRIED, *self.package.notes])

    def apply(self, choices=None, remove=(), accept_status=False):
        with unreal.ScopedEditorTransaction("Import from Scenographist"):
            rows = apply.apply_plan(self.package, self.adapter, self.adapter.ledger(), self.plan, choices, remove, accept_status, self.drawn)
        # The count the manifest promises, read back from the level.
        here = {o["id"]: len(o["fields"]["collision"]) for o in self.adapter.observe()}
        wrong = [k for k, r in rows.items() if r["action"] in ("add", "update") and k in self.package.objects
                 and "collision" in r["apply"] and here.get(k) != len(self.package.objects[k]["collision"])]
        if wrong:
            raise Refused(f"The collision of {', '.join(wrong[:5])} does not match the pack. Undo the import.")
        self.check()
        return rows


def open_pack(path, receipt, digest=None):
    return Session(packages.read_engine_pack(path, receipt, digest))
