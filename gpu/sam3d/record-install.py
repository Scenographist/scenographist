"""Record/verify actual pip and conda evidence; never resolve or approve a lock."""
from pathlib import Path
import re
import subprocess
import sys
from urllib.parse import urlparse

NAMES = ('sam3d', 'sam3')


def credential_free(text):
    for value in re.findall(r'(?:git\+)?https?://[^\s]+', text):
        url = urlparse(value)
        if (url.username or url.password or url.query
                or re.search(r'(?:^|/)t/[^/]+', url.path)):
            raise RuntimeError('Credential-bearing dependency URL cannot be recorded')


def conda_explicit(text, require_marker=True):
    credential_free(text)
    lines = [line.strip() for line in text.splitlines() if line.strip() and not line.lstrip().startswith('#')]
    if lines and lines[0] == '@EXPLICIT':
        lines = lines[1:]
    elif require_marker:
        raise RuntimeError('Conda approval requires an @EXPLICIT lock')
    if not lines or len(set(lines)) != len(lines):
        raise RuntimeError('Conda lock must contain unique package URLs')
    for line in lines:
        url = urlparse(line)
        if (url.scheme != 'https' or not url.hostname or not re.fullmatch(r'[a-f0-9]{64}', url.fragment)
                or not url.path.endswith(('.conda', '.tar.bz2'))
                or not re.search(r'/(?:linux-64|noarch)/', url.path)):
            raise RuntimeError('Conda lock requires Linux/noarch HTTPS packages with SHA-256')
    return '# platform: linux-64\n@EXPLICIT\n' + '\n'.join(sorted(lines)) + '\n'


def approved_locks(root):
    for name in NAMES:
        for extension in ('freeze', 'constraints', 'conda-explicit.txt'):
            path = root / 'locks' / (name + '.' + extension)
            if not path.is_file() or not path.read_text().strip():
                raise RuntimeError('Missing approved installation lock')
            credential_free(path.read_text())
        conda_explicit((root / 'locks' / (name + '.conda-explicit.txt')).read_text())


def record_install(name, mode, root=Path('/app')):
    if name not in NAMES or mode not in ('record', 'verify'):
        raise RuntimeError('Expected sam3/sam3d and record/verify mode')
    if mode == 'verify':
        approved_locks(root)
    freeze = subprocess.check_output([sys.executable, '-m', 'pip', 'freeze', '--all'], text=True)
    credential_free(freeze)
    # Pinned micromamba 2.3.2 list does not print the @EXPLICIT marker. Add it
    # after validating URLs, excluding pip entries and requesting actual hashes.
    raw_conda = subprocess.check_output(
        ['/usr/local/bin/micromamba', 'list', '--explicit', '--sha256', '--no-pip', '-p', sys.prefix], text=True)
    banner = "List of packages in environment: " + sys.prefix + "\n"
    if raw_conda.startswith(banner):
        raw_conda = raw_conda[len(banner):]
    conda = conda_explicit(raw_conda, require_marker=False)
    if mode == 'verify':
        expected = (root / 'locks' / (name + '.freeze')).read_text()
        if sorted(freeze.splitlines()) != sorted(expected.splitlines()):
            raise RuntimeError('Pip installation differs from approved freeze')
        expected_conda = conda_explicit((root / 'locks' / (name + '.conda-explicit.txt')).read_text())
        if conda != expected_conda:
            raise RuntimeError('Conda installation differs from approved explicit lock')
    # Validate both transcripts before publishing any of their files.
    records = root / 'build-records'
    records.mkdir(parents=True, exist_ok=True)
    (records / (name + '.freeze')).write_text(freeze)
    constraints = '\n'.join(line for line in freeze.splitlines() if '==' in line and not line.startswith('#')) + '\n'
    (records / (name + '.constraints')).write_text(constraints)
    (records / (name + '.conda-explicit.txt')).write_text(conda)
    (records / 'pins.json').write_text((root / 'pins.json').read_text())


if __name__ == '__main__':
    if sys.argv[1:] == ['--check-locks']:
        approved_locks(Path('/app'))
    else:
        record_install(*sys.argv[1:])
