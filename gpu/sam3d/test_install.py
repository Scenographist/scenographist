"""Fake installation transcripts: not CUDA builds or approved package locks."""
import pathlib
import runpy
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

SCRIPT = pathlib.Path(__file__).with_name('record-install.py')
FREEZE = 'numpy==1.26.4\n'
CONDA = '# platform: linux-64\n@EXPLICIT\nhttps://conda.example/linux-64/python-3.11.conda#' + 'a' * 64 + '\n'


class InstallationTest(unittest.TestCase):
    def prepare(self, root):
        (root / 'locks').mkdir()
        (root / 'build-records').mkdir()
        (root / 'pins.json').write_text('{}')
        for name in ['sam3', 'sam3d']:
            for extension, text in [('freeze', FREEZE), ('constraints', FREEZE), ('conda-explicit.txt', CONDA)]:
                (root / 'locks' / (name + '.' + extension)).write_text(text)

    def invoke(self, root, conda, mode='verify'):
        original_path = pathlib.Path
        def output(command, **kwargs):
            return FREEZE if 'freeze' in command else conda
        with patch.object(pathlib, 'Path', side_effect=lambda p: root if p == '/app' else original_path(p)), \
             patch.object(sys, 'argv', [str(SCRIPT), 'sam3d', mode]), \
             patch.object(subprocess, 'check_output', side_effect=output) as calls:
            runpy.run_path(str(SCRIPT), run_name='__main__')
            return calls.call_args_list

    def test_verify_rejects_conda_drift_even_with_identical_pip_freeze(self):
        with tempfile.TemporaryDirectory() as directory:
            root = pathlib.Path(directory)
            self.prepare(root)
            with self.assertRaises(RuntimeError):
                self.invoke(root, CONDA.replace('python-3.11', 'python-3.12'))

    def test_verify_requires_conda_approval(self):
        with tempfile.TemporaryDirectory() as directory:
            root = pathlib.Path(directory)
            self.prepare(root)
            (root / 'locks/sam3d.conda-explicit.txt').unlink()
            with self.assertRaises(RuntimeError):
                self.invoke(root, CONDA)

    def test_conda_credentials_never_reach_installation_records(self):
        with tempfile.TemporaryDirectory() as directory:
            root = pathlib.Path(directory)
            self.prepare(root)
            with self.assertRaises(RuntimeError):
                self.invoke(root, CONDA.replace('https://', 'https://owner:private-key@'), mode='record')
            self.assertFalse((root / 'build-records/sam3d.conda-explicit.txt').exists())

    def test_exact_approval_replays_a_canonical_hashed_conda_record(self):
        with tempfile.TemporaryDirectory() as directory:
            root = pathlib.Path(directory)
            self.prepare(root)
            # Pinned micromamba list output includes a banner but no marker.
            raw = 'List of packages in environment: ' + sys.prefix + '\n\n' + CONDA.split('@EXPLICIT\n')[1]
            calls = self.invoke(root, raw)
            self.assertEqual((root / 'build-records/sam3d.conda-explicit.txt').read_text(), CONDA)
            command = calls[1].args[0]
            self.assertIn('--sha256', command)
            self.assertIn('--no-pip', command)

    def test_pip_drift_and_unhashed_or_query_credential_urls_fail(self):
        with tempfile.TemporaryDirectory() as directory:
            root = pathlib.Path(directory)
            self.prepare(root)
            (root / 'locks/sam3d.freeze').write_text('numpy==0.0.0\n')
            with self.assertRaises(RuntimeError):
                self.invoke(root, CONDA)
            (root / 'locks/sam3d.freeze').write_text(FREEZE)
            for data in [CONDA.rsplit('#', 1)[0] + '\n', CONDA.replace('.conda#', '.conda?token=fixture-secret#')]:
                with self.subTest(), self.assertRaises(RuntimeError):
                    self.invoke(root, data)
