"""Reading and refusing packages.   python3 -m unittest discover -s integrations/core/tests"""
import json
import os
import tempfile
import unittest
import zipfile
from pathlib import Path

import support
from scenographist_core import Refused, glb, package
from scenographist_core.canonical import canonical_json, digest_of, read_json


class Packages(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.folder = Path(folder.name)

    def zip(self, entries, name="take.zip"):
        return support.write_zip(self.folder / name, entries)

    def refuses(self, words, call, *args):
        with self.assertRaises(Refused) as caught:
            call(*args)
        self.assertIn(words, str(caught.exception))

    def test_the_digest_is_the_one_the_production_code_sealed(self):
        saved = json.loads((support.ROOT / "tests/fixtures/publication/external-return-case.json").read_text())["publication"]
        self.assertEqual(digest_of(saved["manifest"]), saved["digest"])

    def test_numbers_are_written_as_javascript_writes_them(self):
        want = {0.0: "0", -0.0: "0", 100.0: "100", 1e-6: "0.000001", 1e-7: "1e-7", 1.5e-9: "1.5e-9", 0.1: "0.1", -2.5: "-2.5", 1e20: "100000000000000000000",
                1e21: "1e+21", 1.25e22: "1.25e+22", 123456.789: "123456.789", 0.44999998807907104: "0.44999998807907104"}
        self.assertEqual({k: canonical_json(k) for k in want}, want)
        self.assertEqual(canonical_json({"\ue000": 1, "\U0001f600": 2, "a": [True, None]}), '{"a":[true,null],"\U0001f600":2,"\ue000":1}')

    def test_a_take_is_read_from_a_zip_and_from_a_folder(self):
        entries = support.take()
        path = self.zip(entries)
        with zipfile.ZipFile(path) as archive:
            archive.extractall(self.folder / "open")
        for source in (path, str(self.folder / "open")):
            read = package.read_take(source)
            self.assertEqual((read.source, list(read.objects)), ({"sceneId": "scn", "revision": 1, "take": "Take 1"}, ["a", "b"]))
        self.assertEqual(read.objects["a"]["material"], {"id": "mat_oak", "look": [[1, 0, 0, 1], 0.5, 0]})
        package.read_take(path, "sha256 " + read.digest.upper())
        self.refuses("digest it should have", package.read_take, path, "0" * 64)

    def test_every_listed_file_must_be_there_and_nothing_else(self):
        for words, edit in {
            "missing files/materials.json": lambda e: e.pop("files/materials.json"),
            "does not list: files/extra.txt": lambda e: e.update({"files/extra.txt": b""}),
            "does not list: run.py": lambda e: e.update({"run.py": b""}),
            "materials.json is not the file": lambda e: e.update({"files/materials.json": b"[]"}),
            "engine/scene.glb is not the file": lambda e: e.update({"files/engine/scene.glb": e["files/engine/scene.glb"] + b"\0"}),
            "no publication.json": lambda e: e.pop("publication.json"),
        }.items():
            with self.subTest(words):
                entries = support.take()
                edit(entries)
                self.refuses(words, package.read_take, self.zip(entries))

    def test_a_path_cannot_leave_the_package_or_hide_another(self):
        for name in ("../evil", "/evil", "a/../../evil", "C:/evil", "a\\evil", "files/.hidden", "files/con.txt", "files/x ", "files//x", "files/e\u0301"):
            with self.subTest(name):
                self.refuses("unsafe path", package.read_take, self.zip([*support.take().items(), (name, b"")]))
        self.refuses("twice", package.read_take, self.zip([*support.take().items(), ("files/MATERIALS.json", b"{}")]))

        def escape(manifest):
            manifest["files"][1]["path"] = "../materials.json"
        self.refuses("unsafe path", package.read_take, self.zip(support.take(change=escape)))

    def test_links_and_locked_entries_are_refused(self):
        entry = zipfile.ZipInfo("files/link")
        entry.external_attr = 0o120777 << 16
        self.refuses("is a link", package.read_take, self.zip([*support.take().items(), (entry, b"/etc/passwd")]))
        with zipfile.ZipFile(self.zip(support.take())) as archive:
            archive.extractall(self.folder / "open")
        os.symlink("/etc", self.folder / "open" / "files" / "etc")
        self.refuses("is a link", package.read_take, str(self.folder / "open"))

    def test_size_limits(self):
        def huge(manifest):
            manifest["files"][0]["bytes"] = package.MAX_BYTES + 1
        self.refuses("larger than 256 MB", package.read_take, self.zip(support.take(change=huge)))
        many = [*support.take().items(), *((f"files/{n}", b"") for n in range(package.MAX_FILES))]
        self.refuses("more than 512 files", package.read_take, self.zip(many))
        self.refuses("too large", package.read_take, self.zip({**support.take(), "publication.json": b" " * (package.MAX_JSON + 1)}))

    def test_a_changed_description_is_refused(self):
        entries = support.take()
        entries["publication.json"] = entries["publication.json"].replace(b'"Box a"', b'"Box z"')
        self.refuses("changed after it was sealed", package.read_take, self.zip(entries))
        for key in ("digest", "publicationId"):
            entries = support.take()
            sealed = json.loads(entries["publication.json"])
            sealed[key] = sealed[key][:-1] + ("0" if sealed[key][-1] != "0" else "1")
            entries["publication.json"] = json.dumps(sealed).encode()
            self.refuses("changed after it was sealed", package.read_take, self.zip(entries))
        entries["publication.json"] = b'{"a": 1, "a": 2}'
        self.refuses("appears twice", package.read_take, self.zip(entries))
        with self.assertRaises(Refused):
            read_json(b'{"a": NaN}', "x")

    def test_objects_must_match_the_layout(self):
        def rename(manifest):
            manifest["objects"][0]["id"] = "z"

        def repeat(manifest):
            manifest["objects"][1]["id"] = "a"

        def drop(manifest):
            manifest["objects"].pop()

        def flat(manifest):
            manifest["objects"][0]["size_m"]["width"] = 0

        def axes(manifest):
            manifest["frame"] = {**support.FRAME, "upAxis": "Z"}
        for words, change in {"exactly once": rename, "two with one id": repeat, "its list does not": drop, "entry for a cannot be read": flat, "axes or units": axes}.items():
            with self.subTest(words):
                self.refuses(words, package.read_take, self.zip(support.take(change=change)))

    def test_a_layout_that_points_outside_is_refused(self):
        doc, binary = glb.read_glb(support.layout(["a"]), "x")
        doc["buffers"][0]["uri"] = "../../secrets.bin"
        self.refuses("outside itself", glb.read_glb, glb.write_glb(doc, binary), "x")
        self.refuses("not a complete GLB", glb.read_glb, support.layout(["a"])[:-4], "x")

    def engine(self, receipt_edit=None, files_edit=None):
        files, receipt = support.engine()
        if files_edit:
            files_edit(files)
            receipt["files"] = support.listed(files)
        answer = receipt_edit(receipt) if receipt_edit else receipt
        (self.folder / "receipt.json").write_text(json.dumps(answer))
        return self.zip(files, "pack.zip"), str(self.folder / "receipt.json")

    def test_an_engine_pack_is_read_with_its_receipt(self):
        read = package.read_engine_pack(*self.engine())
        self.assertEqual((read.target, read.notes, len(read.objects["a"]["collision"])), ("ue5", ["Lights are left out."], 1))
        wrapped = package.read_engine_pack(*self.engine(lambda r: {"receipt": r, "digest": digest_of(r), "revoked": None}))
        reissued = package.read_engine_pack(*self.engine(lambda r: {**r, "sequence": 2, "recipient": "Someone else"}))
        self.assertEqual({read.digest}, {wrapped.digest, reissued.digest})  # The same files, whoever the receipt is for.

    def test_an_engine_pack_is_refused(self):
        pack, _ = self.engine()
        self.refuses("Choose the pack's receipt", package.read_engine_pack, pack, str(self.folder / "none.json"))
        self.refuses("revoked", package.read_engine_pack, *self.engine(lambda r: {"receipt": r, "digest": digest_of(r), "revoked": {"at": "x"}}))
        self.refuses("changed after it was issued", package.read_engine_pack, *self.engine(lambda r: {"receipt": r, "digest": "0" * 64}))
        self.refuses("not the receipt of an engine pack", package.read_engine_pack, *self.engine(lambda r: {**r, "pack": "bim"}))
        self.refuses("another scene or revision", package.read_engine_pack, *self.engine(lambda r: {**r, "source": {**r["source"], "revision": 9}}))

        def lose_a_piece(files):
            files["engine/collision.glb"] = support.layout(["a"], "objectId", shape="box")
        self.refuses("disagree about b", package.read_engine_pack, *self.engine(files_edit=lose_a_piece))

    def test_the_copy_an_editor_imports(self):
        data = support.layout(["a", "b", "c"])
        doc, binary = glb.read_glb(glb.import_copy(data, "x", {2: "scn_0", 0: "scn_1"}), "copy")
        self.assertEqual([(n["name"], n["extras"]["id"], n["translation"][0]) for n in doc["nodes"]], [("scn_0", "c", 2), ("scn_1", "a", 0)])
        self.assertEqual([m["name"] for m in doc["meshes"]], ["scn_0", "scn_1"])
        self.assertEqual(binary, glb.read_glb(data, "x")[1])


if __name__ == "__main__":
    unittest.main()
