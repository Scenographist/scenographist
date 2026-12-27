"""What can be checked about the Unity package without a C# compiler: its constants match the Python core.

This does not run or compile any C#. The package has not yet been opened in Unity.
"""
import json
import re
import unittest

import support
from scenographist_core import package, plan

UNITY = support.INTEGRATIONS / "unity/com.scenographist.importer"


class UnitySource(unittest.TestCase):
    def test_fields_and_limits_match_the_core(self):
        rules = (UNITY / "Editor/Core/Plan.cs").read_text()
        reader = (UNITY / "Editor/Core/EnginePack.cs").read_text()
        fields = re.search(r"Fields = \{ (.*?) \};", rules)[1]
        self.assertEqual(tuple(json.loads(f"[{fields}]")), plan.FIELDS)
        self.assertIn(f'LedgerFormat = "{plan.LEDGER}"', rules)
        self.assertIn(f"MaxFiles = {package.MAX_FILES},", reader)
        self.assertEqual((package.MAX_JSON, package.MAX_BYTES), (8 * 1024 * 1024, 256 * 1024 * 1024))
        self.assertIn("MaxJson = 8 * 1024 * 1024", reader)
        self.assertIn("MaxBytes = 256L * 1024 * 1024", reader)

    def test_the_shared_cases_name_every_action(self):
        cases = json.loads((UNITY / "Tests/Editor/PlanVectors.json").read_text())["cases"]
        self.assertEqual({r["action"] for c in cases for r in c["rows"]},
                         {"add", "update", "unchanged", "edited_locally", "removed_upstream", "conflict"})

    def test_package_files_are_json(self):
        for path in [UNITY / "package.json", *UNITY.rglob("*.asmdef")]:
            json.loads(path.read_text())


if __name__ == "__main__":
    unittest.main()
