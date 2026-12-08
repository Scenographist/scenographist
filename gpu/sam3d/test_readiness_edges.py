"""Deployment boundary regressions, using authored files rather than weights."""
import hashlib
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
from diagnostics import preflight
from cost import estimate


class ReadinessEdgesTest(unittest.TestCase):
    def model_tree(self, root):
        pins = json.loads(Path(__file__).with_name('pins.json').read_text())
        names = ['sam3/sam3.pt', 'sam3d/checkpoints/pipeline.yaml']
        for name in names:
            path = root / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(b'authored CPU fixture, not a checkpoint')
        manifest = {'revisions': {n: pins[n]['checkpoint_revision'] for n in ['sam3', 'sam3d']},
                    'files': {n: hashlib.sha256((root / n).read_bytes()).hexdigest() for n in names}}
        (root / 'manifest.json').write_text(json.dumps(manifest))
        return manifest

    def test_unlisted_model_file_is_not_verified(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            self.model_tree(root)
            (root / 'sam3d/checkpoints/unlisted.ckpt').write_bytes(b'not inventoried')
            with self.assertRaises(RuntimeError):
                preflight(model_root=root)

    def test_models_load_cannot_be_silently_skipped(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            self.model_tree(root)
            with self.assertRaises(ValueError):
                preflight(model_root=root, load_models=True)

    def test_configured_checkpoint_must_belong_to_verified_manifest(self):
        with tempfile.TemporaryDirectory() as directory, tempfile.TemporaryDirectory() as other:
            root = Path(directory)
            self.model_tree(root)
            path = Path(other) / 'different.pt'
            path.write_bytes(b'outside manifest')
            with patch.dict('os.environ', {'SAM3_CHECKPOINT': str(path)}), self.assertRaises(RuntimeError):
                preflight(model_root=root)

    def test_symlink_directory_cannot_bypass_model_inventory(self):
        with tempfile.TemporaryDirectory() as directory, tempfile.TemporaryDirectory() as other:
            root = Path(directory)
            self.model_tree(root)
            (Path(other) / 'unlisted.pt').write_bytes(b'outside snapshot')
            (root / 'sam3d/external').symlink_to(other, target_is_directory=True)
            with self.assertRaises(RuntimeError):
                preflight(model_root=root)

    def test_cost_overflow_and_boolean_object_count_are_refused(self):
        for args in [(1e308, 1e308, 1e308, 12), (1, 1, 1, True)]:
            with self.subTest(args=args), self.assertRaises(ValueError):
                estimate(*args)

    def test_health_requires_one_endpoint_id_before_any_network_call(self):
        from diagnostics import host_health
        for endpoint in ['https://api.runpod.ai/v2/id/../other', 'https://api.runpod.ai/v2/id/status',
                         'https://api.runpod.ai:8443/v2/id']:
            with self.subTest(endpoint=endpoint), patch('requests.get') as get:
                with self.assertRaises(ValueError):
                    host_health(endpoint, 'fixture-key')
                get.assert_not_called()

    def test_health_does_not_accept_an_oversized_response(self):
        from diagnostics import host_health
        class Reply:
            status_code = 200
            def json(self):
                return {'workers': {}, 'jobs': {}, 'extra': 'x' * (128 * 1024)}
            def iter_content(self, size):
                yield json.dumps(self.json()).encode()
            def __enter__(self):
                return self
            def __exit__(self, *args):
                pass
        with patch('requests.get', return_value=Reply()):
            self.assertFalse(host_health('https://api.runpod.ai/v2/fixture', 'fixture-key')['healthy'])

    def test_failed_health_returns_a_failing_cli_status(self):
        from contextlib import redirect_stdout
        import io
        import sys
        from diagnostics import main
        with patch.dict('os.environ', {'SAM3D_ENDPOINT': 'https://api.runpod.ai/v2/fixture', 'SAM3D_API_KEY': 'fixture-key'}), \
             patch.object(sys, 'argv', ['diagnostics.py', '--host-health']), \
             patch('diagnostics.host_health', return_value={'healthy': False}), redirect_stdout(io.StringIO()):
            self.assertEqual(main(), 1)

    def test_manifest_cli_round_trip_tracks_new_files(self):
        import runpy
        import sys
        from model_files import model_files
        script = Path(__file__).with_name('model-manifest.py')
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            self.model_tree(root)
            extra = root / 'sam3d/checkpoints/extra.ckpt'
            extra.write_bytes(b'CPU fixture; not a checkpoint')
            with patch.object(sys, 'argv', [str(script), str(root)]):
                runpy.run_path(str(script), run_name='__main__')
            self.assertFalse(preflight(model_root=root)['gpu_tested'])
            manifest = json.loads((root / 'manifest.json').read_text())
            self.assertEqual(set(manifest['files']), set(model_files(root)))
            extra.write_bytes(b'changed')
            with self.assertRaises(RuntimeError):
                preflight(model_root=root)
