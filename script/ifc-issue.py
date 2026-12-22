"""Offline BCF 3.0 coordination issue and companion readback for an IFC opening."""
import argparse
import hashlib
import json
from pathlib import Path

from bcf.v3 import model
from bcf.v3.bcfxml import BcfXml
import ifcopenshell


def digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def write_issue(ifc_path, guid, title, author, out):
    if out.exists():
        raise ValueError("Issue output already exists")
    source = ifcopenshell.open(ifc_path)
    opening = source.by_guid(guid)
    if not opening.is_a("IfcOpeningElement") or len(opening.VoidsElements) != 1:
        raise ValueError("Choose an opening with exactly one verified IFC host relationship")
    project = source.by_type("IfcProject")[0]
    fingerprint = digest(ifc_path)
    bcf = BcfXml.create_new(project_name=project.Name)
    topic = bcf.add_topic(title, f"IFC companion SHA-256 {fingerprint}", author, "Issue", "Open")
    topic.header = model.Header(files=model.HeaderFiles(file=[
        model.File(filename=ifc_path.name, reference=ifc_path.name, ifc_project=project.GlobalId, is_external=True),
    ]))
    view = topic.add_viewpoint(opening)
    bcf.save(out)
    return {"topic": topic.guid, "viewpoint": view.visualization_info.guid, "opening": guid, "ifcSha256": fingerprint}


def read_issue(bcf_path, topic_id, ifc_path):
    bcf = BcfXml.load(bcf_path)
    if not bcf or bcf.get_version() != "3.0":
        raise ValueError("Expected a readable BCF 3.0 issue")
    topic = bcf.get_topics()[topic_id.lower()]
    if len(topic.viewpoints) != 1 or not topic.header:
        raise ValueError("Expected one viewpoint and an explicit IFC attachment")
    view = next(iter(topic.viewpoints.values())).visualization_info
    [component] = view.components.selection.component
    guid = component.ifc_guid
    [file] = topic.header.files.file
    if view.perspective_camera is None and view.orthogonal_camera is None:
        raise ValueError("Missing issue camera")
    source = ifcopenshell.open(ifc_path)
    try:
        opening = source.by_guid(guid)
    except RuntimeError:
        opening = None
    selected = opening is not None and opening.is_a("IfcOpeningElement") and len(opening.VoidsElements) == 1
    exact = file.filename == ifc_path.name and topic.topic.description == f"IFC companion SHA-256 {digest(ifc_path)}"
    status = ("exact_companion" if exact else "present_in_revised_companion") if selected else "unresolved_element"
    return {"topic": topic.guid, "viewpoint": view.guid, "opening": guid, "status": status,
            "companionSha256": digest(ifc_path), "sameReleasedCompanion": exact}


if __name__ == "__main__":
    cli = argparse.ArgumentParser()
    sub = cli.add_subparsers(dest="action", required=True)
    issue = sub.add_parser("issue")
    issue.add_argument("ifc", type=Path)
    issue.add_argument("opening")
    issue.add_argument("out", type=Path)
    issue.add_argument("--title", required=True)
    issue.add_argument("--author", required=True)
    read = sub.add_parser("read")
    read.add_argument("bcf", type=Path)
    read.add_argument("topic")
    read.add_argument("ifc", type=Path)
    a = cli.parse_args()
    result = write_issue(a.ifc, a.opening, a.title, a.author, a.out) if a.action == "issue" else read_issue(a.bcf, a.topic, a.ifc)
    print(json.dumps(result, indent=2))
