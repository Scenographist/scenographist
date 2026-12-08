"""CPU-only deployment tooling tests; never discovers credentials or sends jobs."""

import hashlib
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
from cost import estimate
from diagnostics import host_health, preflight


class DeploymentTest(unittest.TestCase):
    def test_cost_requires_explicit_finite_inputs(self):
        # Arithmetic fixture values, NOT a host price quote.
        self.assertAlmostEqual(estimate(0.001, 10, 2, 3, 1, 2)["total_usd"], 3.016)
        for rate in [-1, float("nan"), float("inf")]:
            with self.assertRaises(ValueError):
                estimate(rate, 10, 2, 3)
        with self.assertRaises(ValueError):
            estimate(1, 10, 2, 13)

    def test_manifest_missing_changed_and_escaping_models(self):
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            with self.assertRaisesRegex(RuntimeError, "Missing owner"):
                preflight(model_root=root)
            pins = json.loads(Path(__file__).with_name("pins.json").read_text())
            files = {
                "sam3/sam3.pt": b"cpu fixture; not weights",
                "sam3d/checkpoints/pipeline.yaml": b"cpu fixture; not pipeline",
            }
            for name, body in files.items():
                path = root / name
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_bytes(body)
            manifest = {
                "revisions": {n: pins[n]["checkpoint_revision"] for n in ["sam3", "sam3d"]},
                "files": {n: hashlib.sha256(b).hexdigest() for n, b in files.items()},
            }
            (root / "manifest.json").write_text(json.dumps(manifest))
            self.assertFalse(preflight(model_root=root)["gpu_tested"])
            (root / "sam3/sam3.pt").write_bytes(b"changed")
            with self.assertRaisesRegex(RuntimeError, "checksum"):
                preflight(model_root=root)
            manifest["files"] = {"../escape": "0" * 64}
            (root / "manifest.json").write_text(json.dumps(manifest))
            with self.assertRaises(RuntimeError):
                preflight(model_root=root)

    def test_health_is_get_only_redacted_and_bounded(self):
        class Reply:
            status_code = 200

            def json(self):
                return {
                    "workers": {"idle": 0, "ready": 1, "not_a_counter": "secret"},
                    "jobs": {"inProgress": 1},
                }

            def iter_content(self, size):
                yield json.dumps(self.json()).encode()

            def __enter__(self):
                return self

            def __exit__(self, *args):
                pass

        with patch("requests.get", return_value=Reply()) as get:
            result = host_health("https://api.runpod.ai/v2/example", "test-key")
            self.assertEqual(
                result,
                {"healthy": True, "workers": {"idle": 0, "ready": 1}, "jobs": {"inProgress": 1}},
            )
            self.assertNotIn("test-key", json.dumps(result))
            self.assertEqual(get.call_args.kwargs["timeout"], (5, 15))
            self.assertFalse(get.call_args.kwargs["allow_redirects"])
        with self.assertRaises(ValueError):
            host_health("https://other.example/v2/id", "key")

    def test_container_source_and_checkpoint_pins_are_immutable(self):
        root = Path(__file__).parent
        pins = json.loads((root / "pins.json").read_text())
        docker = (root / "Dockerfile").read_text()
        import re

        for name in ["sam3", "sam3d"]:
            self.assertRegex(pins[name]["commit"], r"^[a-f0-9]{40}$")
            self.assertRegex(pins[name]["checkpoint_revision"], r"^[a-f0-9]{40}$")
        self.assertEqual(len(re.findall(r"^FROM .*@sha256:[a-f0-9]{64}", docker, re.M)), 2)
        self.assertNotIn("HF_TOKEN", docker)
        self.assertFalse(pins["gpu_build_verified"])
        self.assertFalse(pins["gpu_inference_verified"])


if __name__ == "__main__":
    unittest.main()


class EvidenceTest(unittest.TestCase):
    def test_record_excludes_job_tokens_and_exception_text(self):
        from benchmark import record

        with tempfile.TemporaryDirectory() as directory:

            def failed(job, **kwargs):
                raise RuntimeError("secret-signed-url")

            evidence = record(
                {"image_url": "secret-signed-url", "upload_url": "secret-token"},
                directory,
                run=failed,
            )
            self.assertEqual(evidence["error_type"], "RuntimeError")
            self.assertNotIn("secret", Path(directory, "timings.json").read_text())
            self.assertEqual(evidence["quality_review"], "pending owner visual review")

    def test_record_hashes_decoded_pixels_and_masks_without_input_urls(self):
        from benchmark import record
        import numpy as np
        from PIL import Image

        image = Image.new("RGB", (4, 3), (20, 40, 60))
        mask = np.ones((3, 4), dtype=bool)
        def fixture(job, **kwargs):
            decoded = kwargs["load"](job["image_url"])
            self.assertEqual(list(kwargs["find"](decoded, 1))[0][2].shape, (3, 4))
            return {"objects": [{}]}
        with tempfile.TemporaryDirectory() as directory, patch("handler.fetch_image", return_value=image), patch("handler.find_objects", return_value=[("private label", .9, mask)]):
            result = record({"image_url": "secret-url"}, directory, run=fixture)
            self.assertEqual(result["input"]["decoded_pixel_sha256"], hashlib.sha256(image.tobytes()).hexdigest())
            self.assertEqual(result["masks"][0]["sha256"], hashlib.sha256(mask.tobytes()).hexdigest())
            self.assertEqual(result["masks"][0]["selected_pixels"], 12)
            self.assertIsNone(result["hardware"])
            self.assertEqual(result["objects"], 1)
            report = Path(directory, "timings.json").read_text()
            self.assertNotIn("secret-url", report)
            self.assertNotIn("private label", report)
            self.assertEqual(result["quality_review"], "pending owner visual review")
