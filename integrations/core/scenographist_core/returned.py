"""The return file that Studio's Review return reads: scenographist.external-return/1 (docs/external-return.md)."""
from . import Refused
from .apply import held
from .plan import same

FORMAT = "scenographist.external-return/1"
FRAME = "metres-y-up-right-xyz"
FIELDS = ("name", "position_m", "rotation_deg", "materialId")


def _with_material_id(fields):
    return {**fields, "materialId": fields["material"]["id"]} if "material" in fields else fields


def build_return(ledger, observed):
    """The document and the plain list of what it leaves out.

    A value nobody changed is written as the take has it, not as the editor rounds it. An adapter gives a
    material that has no Scenographist id as an object, never as text, so it cannot pass for an id.
    """
    if ledger["kind"] != "take":
        raise Refused("Only a published take can be returned. An engine pack has no record in Studio to compare with.")
    waiting = held(ledger)
    if waiting:
        raise Refused(f"Some objects still wait for a choice ({', '.join(waiting[:5])}). Choose, then export again.")
    rows, left_out = [], []
    for item in sorted(observed, key=lambda o: o["id"]):
        key, now, record = item["id"], item["fields"], ledger["objects"].get(item["id"])
        if not record or record["digest"] != ledger["digest"]:
            left_out.append(f"{key}: not in the take that was imported")
            continue
        values = {}
        now, was, marks = _with_material_id(now), _with_material_id(record["was"]), _with_material_id(record["marks"])
        for field in FIELDS:
            if field not in now or same(field, now[field], marks.get(field, was[field])):
                values[field] = was[field]
            elif field in ("position_m", "rotation_deg") and not isinstance(now[field], dict):
                left_out.append(f"{key}: it is sheared, mirrored or flat, so it has no position Studio can read")
                break
            elif field == "materialId" and not isinstance(now[field], (str, type(None))):
                left_out.append(f"{key}: its material did not come from Scenographist")
            elif field == "name" and not 0 < len(now[field].encode("utf-16-le")) // 2 <= 200:
                left_out.append(f"{key}: its name is longer than Studio allows")
            else:
                values[field] = now[field]
        if not isinstance(now.get("size_m", {}), dict):
            continue
        for field, text in (("size_m", "its size"), ("geometry", "its shape"), ("material", "its material's colour or finish")):
            if field == "material" and now.get("materialId") != marks.get("materialId", was["materialId"]):
                continue  # Another material, and its id says so.
            if field in now and not same(field, now[field], marks.get(field, was[field])):
                left_out.append(f"{key}: {text} changed here, and a return file cannot carry that")
        rows.append({"sourceId": key, "occurrenceId": key, "action": "observe", "properties": values})
    for key in sorted(set(ledger["objects"]) - {o["id"] for o in observed}):
        if ledger["objects"][key]["digest"] == ledger["digest"]:
            left_out.append(f"{key}: deleted here; Studio keeps it")
    if not rows or len(rows) > 1000:
        raise Refused("A return file holds 1 to 1000 objects.")
    return {"format": FORMAT, "sentDigest": ledger["digest"], "mode": "editable", "frame": FRAME, "objects": rows}, left_out
