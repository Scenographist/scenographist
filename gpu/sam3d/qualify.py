"""Checks a private SAM3D GPU qualification record (#479). Reads one file; runs, downloads and rents nothing.

Six conditions must each have been observed on a real NVIDIA GPU: resource
limits, cancellation, a missing device, driver compatibility, cleanup and
exactly one settlement. The right to use each model comes first. A CPU pass, a
software device, a fixture or an unanswered field never qualifies, and the best
result is "ready-for-owner-review": this tool approves nothing.

    python gpu/sam3d/qualify.py --template > private/record.json
    python gpu/sam3d/qualify.py --record private/record.json
"""

import argparse
from datetime import datetime
import json
from pathlib import Path
import re

SCHEMA = "scenographist.sam3d-qualification/1"
PINS = json.loads(Path(__file__).with_name("pins.json").read_text())
MODELS = ("sam3", "sam3d")
SHA = re.compile(r"[0-9a-f]{64}")
IMAGE = re.compile(r"sha256:[0-9a-f]{64}")
PRIVATE = re.compile(r"https?://|Bearer |X-Amz-|\b(?:hf|rpa|sk)_[A-Za-z0-9]{8,}", re.I)
NOT_A_GPU = re.compile(r"swiftshader|llvmpipe|lavapipe|software|simulat|virtual|fixture|cpu", re.I)
MIN_VRAM_MIB = 32 * 1024

# Each condition: what to do, then the facts to write down with the value that passes.
CONDITIONS = {
    "resource_limits": ("Run one job near the limits, then one over the time limit.",
        {"peak_vram_mib": int, "vram_mib": int, "over_limit_stopped": True, "next_job_succeeded": True}),
    "cancellation": ("Cancel one job while it waits and one during reconstruction.",
        {"waiting_job_ran": False, "running_job_stopped_seconds": float, "stop_limit_seconds": float, "output_published": False}),
    "missing_device": ("Start the same image without a GPU.",
        {"started_accepting_work": False, "reported_reason": str}),
    "driver_compatibility": ("Load both models and run each once on the approved driver.",
        {"sam3_ran": True, "sam3d_ran": True, "fell_back_to_cpu": False}),
    "cleanup": ("List files, processes and GPU memory after success, failure and cancellation, then remove the machine.",
        {"files_left": 0, "processes_left": 0, "vram_left_mib": 0, "provider_resources_left": 0}),
    "one_settlement": ("Deliver the same finished job twice, and lose one completion reply.",
        {"completions_sent": int, "settlements": 1, "outputs_published": 1}),
}


def template():
    return {
        "schema": SCHEMA,
        "evidence": None,
        "rights": {model: {"licence_accepted_by_owner": None, "accepted_at": None, "purpose_recorded_in_register": None, "checkpoint_revision": None, "manifest_sha256": None} for model in MODELS},
        "approval": {"rental_approved_by_owner": None, "input": None, "spending_limit_recorded": None, "gpu": None, "driver": None},
        "image": {"digest": None, "lock_mode": None},
        "gpu": {"name": None, "driver": None, "torch_cuda_available": None},
        "input_sha256": None,
        "output": {"sha256": None, "checked_on_another_machine": None, "check_state": None},
        "conditions": {name: {"how": how, "observed_at": None, "log_sha256": None, "facts": {key: None for key in facts}} for name, (how, facts) in CONDITIONS.items()},
    }


def when(value):
    try:
        return datetime.fromisoformat(value.replace("Z", "+00:00")).tzinfo is not None
    except (AttributeError, ValueError):
        return False


def number(value):
    return isinstance(value, (int, float)) and not isinstance(value, bool) and 0 <= value < float("inf")


def matches(value, wanted):
    """True only for the exact kind of value. True is not 1 here, and a missing answer is never a pass."""
    if wanted is int:
        return number(value) and isinstance(value, int)
    if wanted is float:
        return number(value)
    if wanted is str:
        return isinstance(value, str) and bool(value.strip())
    return type(value) is type(wanted) and value == wanted


def problems(record):
    if not isinstance(record, dict) or record.get("schema") != SCHEMA:
        return ["record: not a SAM3D qualification record"]
    found = []

    def part(*path):
        value = record
        for key in path:
            value = value.get(key) if isinstance(value, dict) else None
        return value

    def need(ok, message):
        if not ok:
            found.append(message)

    if PRIVATE.search(json.dumps(record)):
        found.append("record: holds a link or a credential; remove it, and replace the credential")
    need(part("evidence") == "observed-on-hardware", "evidence: must be observed-on-hardware; a CPU pass or a fixture is not GPU evidence")
    for model in MODELS:
        need(part("rights", model, "licence_accepted_by_owner") is True and when(part("rights", model, "accepted_at")), f"rights.{model}: the owner has not accepted the licence")
        need(part("rights", model, "purpose_recorded_in_register") is True, f"rights.{model}: no recorded purpose (D6)")
        need(part("rights", model, "checkpoint_revision") == PINS[model]["checkpoint_revision"], f"rights.{model}: not the pinned checkpoint")
        need(SHA.fullmatch(str(part("rights", model, "manifest_sha256"))), f"rights.{model}: no manifest digest")
    need(part("approval", "rental_approved_by_owner") is True and part("approval", "spending_limit_recorded") is True, "approval: no approved rental with a spending limit (D2b)")
    need(part("approval", "input") == "synthetic", "approval: the input must be synthetic")
    need(IMAGE.fullmatch(str(part("image", "digest"))), "image: no digest")
    need(part("image", "lock_mode") == "verify", "image: not built from the approved locks")
    need(SHA.fullmatch(str(part("input_sha256"))), "input: no digest")
    need(SHA.fullmatch(str(part("output", "sha256"))) and part("output", "checked_on_another_machine") is True and part("output", "check_state") == "well-formed", "output: not checked with verify_output.py away from the GPU machine")
    name, driver = part("gpu", "name"), str(part("gpu", "driver"))
    need(isinstance(name, str) and name.strip() and not NOT_A_GPU.search(name), "gpu: not a named NVIDIA GPU")
    need(name == part("approval", "gpu") and re.fullmatch(r"\d{3}\.\d+(?:\.\d+)?", driver) and driver == part("approval", "driver"), "gpu: not the approved GPU and driver")
    need(part("gpu", "torch_cuda_available") is True, "gpu: CUDA was not available")
    for condition, (_, facts) in CONDITIONS.items():
        need(when(part("conditions", condition, "observed_at")) and SHA.fullmatch(str(part("conditions", condition, "log_sha256"))), f"{condition}: no dated log")
        for key, wanted in facts.items():
            need(matches(part("conditions", condition, "facts", key), wanted), f"{condition}: {key} is missing or does not pass")
    facts = lambda condition, key: part("conditions", condition, "facts", key)
    peak, vram = facts("resource_limits", "peak_vram_mib"), facts("resource_limits", "vram_mib")
    if number(peak) and number(vram):
        need(vram >= MIN_VRAM_MIB, "resource_limits: the GPU has less than 32 GiB")
        need(0 < peak < vram, "resource_limits: peak memory is not between 0 and the GPU's size")
    stopped, limit = facts("cancellation", "running_job_stopped_seconds"), facts("cancellation", "stop_limit_seconds")
    if number(stopped) and number(limit):
        need(stopped <= limit, "cancellation: the job stopped too late")
    sent = facts("one_settlement", "completions_sent")
    if number(sent):
        need(sent >= 2, "one_settlement: the completion was not repeated, so nothing was tested")
    return found


def review(record):
    found = problems(record)
    return {"state": "not-qualified" if found else "ready-for-owner-review", "conditions": len(CONDITIONS), "problems": found}


if __name__ == "__main__":
    p = argparse.ArgumentParser(description="Check a private SAM3D GPU qualification record")
    group = p.add_mutually_exclusive_group(required=True)
    group.add_argument("--template", action="store_true", help="print an empty record")
    group.add_argument("--record", type=Path)
    args = p.parse_args()
    if args.template:
        print(json.dumps(template(), indent=2))
        raise SystemExit(0)
    result = review(json.loads(args.record.read_text()))
    print(json.dumps(result, indent=2))
    raise SystemExit(1 if result["problems"] else 0)
