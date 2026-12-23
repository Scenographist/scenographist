"""Inventory an owner-provided offline snapshot without importing model code."""
from pathlib import Path


def model_files(root):
    root = Path(root).resolve()
    result = {}
    for name in ['sam3', 'sam3d']:
        folder = root / name
        if folder.is_symlink() or not folder.is_dir():
            raise RuntimeError('Both materialized model directories must exist')
        for path in folder.rglob('*'):
            if '.cache' in path.relative_to(root).parts:
                continue
            # Directory links otherwise hide files from rglob and its manifest.
            if path.is_symlink() or not path.resolve().is_relative_to(root):
                raise RuntimeError('Model snapshot must not contain symbolic links')
            if path.is_file():
                result[path.relative_to(root).as_posix()] = path
    return dict(sorted(result.items()))
