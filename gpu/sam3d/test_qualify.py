"""#479: the qualification checker. Every record here is made up; none is evidence of a GPU run."""

import copy
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

from qualify import CONDITIONS, MODELS, PINS, problems, review, template


def made_up():
    """Passes every rule, so that each test can break one thing. The GPU does not exist."""
    r, digest, at = template(), "a" * 64, "2027-01-05T10:00:00Z"
    r.update(evidence="observed-on-hardware", input_sha256=digest)
    for model in MODELS:
        r["rights"][model] = {"licence_accepted_by_owner": True, "accepted_at": at, "purpose_recorded_in_register": True, "checkpoint_revision": PINS[model]["checkpoint_revision"], "manifest_sha256": digest}
    r["approval"] = {"rental_approved_by_owner": True, "input": "synthetic", "spending_limit_recorded": True, "gpu": "NVIDIA Example 48GB", "driver": "000.00"}
    r["image"] = {"digest": f"sha256:{digest}", "lock_mode": "verify"}
    r["output"] = {"sha256": digest, "checked_on_another_machine": True, "check_state": "well-formed"}
    r["gpu"] = {"name": "NVIDIA Example 48GB", "driver": "000.00", "torch_cuda_available": True}
    answers = {"peak_vram_mib": 30000, "vram_mib": 49152, "running_job_stopped_seconds": 4.5, "stop_limit_seconds": 30, "reported_reason": "no CUDA device", "completions_sent": 3}
    for name, (_, facts) in CONDITIONS.items():
        r["conditions"][name].update(observed_at=at, log_sha256=digest, facts={k: answers.get(k, v) for k, v in facts.items()})
    return r


class Qualification(unittest.TestCase):
    def broken(self, change):
        record = copy.deepcopy(made_up())
        change(record)
        return "\n".join(problems(record))

    def test_the_best_result_still_waits_for_the_owner(self):
        self.assertEqual(review(made_up()), {"state": "ready-for-owner-review", "conditions": 6, "problems": []})

    def test_an_empty_record_fails_every_part(self):
        found = "\n".join(problems(template()))
        for part in ["evidence:", "rights.sam3:", "rights.sam3d:", "approval:", "image:", "gpu:", "input:", "output:", *[f"{c}:" for c in CONDITIONS]]:
            self.assertIn(part, found)

    def test_each_fact_must_be_answered_and_right(self):
        for condition, (_, facts) in CONDITIONS.items():
            for key, wanted in facts.items():
                wrong = [None, "yes" if wanted is not str else " ", -1]
                if not isinstance(wanted, type):
                    wrong.append((not wanted) if isinstance(wanted, bool) else wanted + 1)
                    wrong.append(int(wanted) if isinstance(wanted, bool) else bool(wanted))
                for value in wrong:
                    with self.subTest(condition=condition, key=key, value=value):
                        self.assertIn(condition, self.broken(lambda r: r["conditions"][condition]["facts"].__setitem__(key, value)))

    def test_no_gpu_claim_from_a_cpu_or_software_run(self):
        self.assertIn("evidence", self.broken(lambda r: r.update(evidence="cpu-fixture")))
        for name in ["CPU", "SwiftShader Device", "llvmpipe", "Virtual GPU", ""]:
            self.assertIn("gpu:", self.broken(lambda r: (r["gpu"].update(name=name), r["approval"].update(gpu=name))))
        self.assertIn("CUDA", self.broken(lambda r: r["gpu"].update(torch_cuda_available=False)))
        self.assertIn("approved GPU and driver", self.broken(lambda r: r["gpu"].update(driver="000.01")))
        fixture = json.loads(Path(__file__).with_name("fixtures").joinpath("cpu-contract.json").read_text())
        self.assertEqual(review(fixture)["state"], "not-qualified")

    def test_model_rights_come_first(self):
        for model in MODELS:
            for key, value in {"licence_accepted_by_owner": "true", "accepted_at": "2027-01-05", "purpose_recorded_in_register": None, "checkpoint_revision": "main", "manifest_sha256": "x"}.items():
                self.assertIn(f"rights.{model}", self.broken(lambda r: r["rights"][model].update({key: value})))

    def test_the_conditions_must_really_have_been_tried(self):
        self.assertIn("nothing was tested", self.broken(lambda r: r["conditions"]["one_settlement"]["facts"].update(completions_sent=1)))
        self.assertIn("too late", self.broken(lambda r: r["conditions"]["cancellation"]["facts"].update(running_job_stopped_seconds=31)))
        self.assertIn("32 GiB", self.broken(lambda r: r["conditions"]["resource_limits"]["facts"].update(vram_mib=24576, peak_vram_mib=20000)))
        self.assertIn("peak memory", self.broken(lambda r: r["conditions"]["resource_limits"]["facts"].update(peak_vram_mib=0)))
        self.assertIn("no dated log", self.broken(lambda r: r["conditions"]["cleanup"].update(log_sha256=None)))

    def test_links_credentials_and_customer_input_are_refused(self):
        self.assertIn("link or a credential", self.broken(lambda r: r["conditions"]["missing_device"]["facts"].update(reported_reason="https://example.test/x")))
        self.assertIn("synthetic", self.broken(lambda r: r["approval"].update(input="customer")))
        for value in [None, [], "x", {"schema": "other"}]:
            self.assertEqual(review(value)["state"], "not-qualified")

    def test_command(self):
        script = str(Path(__file__).with_name("qualify.py"))
        run = lambda *args: subprocess.run([sys.executable, script, *args], capture_output=True, text=True)
        empty = run("--template")
        self.assertEqual((empty.returncode, json.loads(empty.stdout)), (0, template()))
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder, "record.json")
            path.write_text(empty.stdout)
            self.assertEqual(run("--record", str(path)).returncode, 1)
            path.write_text(json.dumps(made_up()))
            self.assertEqual(run("--record", str(path)).returncode, 0)


if __name__ == "__main__":
    unittest.main()
