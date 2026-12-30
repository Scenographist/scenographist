"""Puts the shared core into each importer and writes one ZIP for each application. Uploads nothing.

    python3 integrations/build.py OUT [--blender-license SPDX:...]

Blender's ZIP needs a licence line, and which licence is the owner's decision (#1311). Without the option
the Blender ZIP is left out. The Unity package shares the test cases, not the code: it is C#.
"""
import argparse
import re
import zipfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
CORE = "scenographist_core"
UNREAL = "Scenographist/Content/Python"


def files_of(folder):
    return {p.relative_to(folder).as_posix(): p.read_bytes() for p in sorted(folder.rglob("*"))
            if p.is_file() and "__pycache__" not in p.parts}


def core(prefix):
    return {f"{prefix}{CORE}/{name}": data for name, data in files_of(HERE / "core" / CORE).items()}


def write(path, files):
    """The same input gives the same bytes: a fixed time and order."""
    with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as archive:
        for name in sorted(files):
            entry = zipfile.ZipInfo(name, (1980, 1, 1, 0, 0, 0))
            entry.compress_type, entry.external_attr = zipfile.ZIP_DEFLATED, 0o644 << 16
            archive.writestr(entry, files[name])
    return path


def blender(out, license_id):
    if not re.fullmatch(r"SPDX:[A-Za-z0-9.+-]+", license_id):
        raise SystemExit("--blender-license is an SPDX name, such as SPDX:Name-1.0")
    files = files_of(HERE / "blender" / "scenographist")
    manifest = files["blender_manifest.toml"].decode()
    files["blender_manifest.toml"] = manifest.replace("\n[permissions]", f'license = ["{license_id}"]\n\n[permissions]', 1).encode()
    return write(out / "scenographist-blender.zip", files | core(""))


def unreal(out):
    return write(out / "scenographist-unreal.zip", files_of(HERE / "unreal") | core(f"{UNREAL}/"))


def unity(out):
    return write(out / "scenographist-unity.zip", files_of(HERE / "unity"))


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("out", type=Path)
    parser.add_argument("--blender-license", dest="license_id")
    args = parser.parse_args()
    args.out.mkdir(parents=True, exist_ok=True)
    made = [unreal(args.out), unity(args.out)]
    if args.license_id:
        made.append(blender(args.out, args.license_id))
    print("\n".join(map(str, made)))
    if not args.license_id:
        print("Blender: not built. Its extension format needs a licence, which is not chosen yet (#1311).")


if __name__ == "__main__":
    main()
