"""Optional XML-schema audit with externally supplied schemas; never silently repairs them.

Usage: python scripts/export-validation/xml_schema.py rig.mvr --mvr-schema mvr.xsd
       --gdtf-schema gdtf.xsd --report xml-report.json
Requires libxml2's xmllint. Schemas are not redistributed with this repository.
"""
import argparse
import hashlib
from io import BytesIO
import json
from pathlib import Path
import shutil
import subprocess
import sys
import zipfile

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("mvr")
parser.add_argument("--mvr-schema", required=True)
parser.add_argument("--gdtf-schema", required=True)
parser.add_argument("--report", required=True)
args = parser.parse_args()
executable = shutil.which("xmllint")
if not executable:
    parser.error("Install libxml2's xmllint for this optional audit")
results = []


def validate(name, data, schema):
    result = subprocess.run([executable, "--nonet", "--noout", "--schema", str(Path(schema).resolve()), "-"],
                            input=data, capture_output=True, timeout=15)
    results.append({"document": name, "schemaSha256": hashlib.sha256(Path(schema).read_bytes()).hexdigest(),
                    "valid": result.returncode == 0, "diagnostic": result.stderr.decode("utf-8", errors="replace")})


with zipfile.ZipFile(args.mvr) as archive:
    validate("GeneralSceneDescription.xml", archive.read("GeneralSceneDescription.xml"), args.mvr_schema)
    for entry in archive.infolist():
        if entry.filename.endswith(".gdtf"):
            if entry.file_size > 4*1024*1024:
                raise ValueError("Reference GDTF exceeds audit budget")
            with zipfile.ZipFile(BytesIO(archive.read(entry))) as profile:
                if profile.getinfo("description.xml").file_size > 4*1024*1024:
                    raise ValueError("Reference XML exceeds audit budget")
                validate(entry.filename+"/description.xml", profile.read("description.xml"), args.gdtf_schema)
report = {"validator": subprocess.run([executable, "--version"], capture_output=True, text=True).stderr.splitlines()[0],
          "results": results, "schemaModifications": False}
Path(args.report).write_text(json.dumps(report, indent=2)+"\n")
print(json.dumps(report, indent=2))
sys.exit(0 if all(result["valid"] for result in results) else 1)
