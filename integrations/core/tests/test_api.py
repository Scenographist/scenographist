"""Listing scenes and takes, and downloading one, against a stub on this computer. No real host is contacted."""
import http.server
import json
import ssl
import subprocess
import tempfile
import threading
import unittest
from unittest import mock
from pathlib import Path

import support
from scenographist_core import Refused, api

TOKEN = "scn_made_up_token"


class Stub(http.server.BaseHTTPRequestHandler):
    answer, download, seen = (200, {}, b""), (200, {}, b""), []

    def do_POST(self):
        body = self.rfile.read(int(self.headers["Content-Length"] or 0)) or b"null"
        self.seen.append((self.path, self.headers["Authorization"], json.loads(body)))
        status, headers, data = self.answer if self.command == "POST" else self.download
        self.send_response(status)
        for name, value in {"Content-Length": str(len(data)), **headers}.items():
            self.send_header(name, value)
        self.end_headers()
        self.wfile.write(data)

    do_GET = do_POST

    def log_message(self, *_):
        pass


class Scenes(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        folder = tempfile.TemporaryDirectory()
        cls.addClassCleanup(folder.cleanup)
        key, cert = str(Path(folder.name) / "key.pem"), str(Path(folder.name) / "cert.pem")
        subprocess.run(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", key, "-out", cert, "-days", "2",
                        "-subj", "/CN=localhost", "-addext", "subjectAltName=DNS:localhost"], check=True, capture_output=True)
        server = http.server.HTTPServer(("127.0.0.1", 0), Stub)
        context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        context.minimum_version = ssl.TLSVersion.TLSv1_2
        context.load_cert_chain(cert, key)
        server.socket = context.wrap_socket(server.socket, server_side=True)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        cls.addClassCleanup(server.server_close)
        cls.addClassCleanup(server.shutdown)
        cls.address, cls.trusted = f"https://localhost:{server.server_port}", ssl.create_default_context(cafile=cert)

    def setUp(self):
        Stub.seen.clear()

    def ask(self, status=200, body=None, headers=None, context="trusted"):
        Stub.answer = (status, headers or {}, json.dumps(body).encode())
        return api.list_scenes(self.address, f" {TOKEN}\n", self.trusted if context == "trusted" else context, timeout=5)

    def test_it_reads_the_list(self):
        scenes = [{"id": "scn", "projectId": "p", "title": "Stage", "discipline": "stage", "revision": 4, "updatedAt": "x"}]
        self.assertEqual(self.ask(body={"jsonrpc": "2.0", "id": 1, "result": {"structuredContent": {"scenes": scenes}}}), [{"id": "scn", "title": "Stage", "revision": 4}])
        path, authorization, body = Stub.seen[0]
        self.assertEqual((path, authorization, body["method"], body["params"]["name"]), ("/api/mcp", f"Bearer {TOKEN}", "tools/call", "list_scenes"))

    def test_the_address_and_tool_are_the_workers_own(self):
        tools = (support.ROOT / "worker/services/mcp/tools.ts").read_text()
        for name in ("list_scenes", "list_publications", "get_publication"):
            self.assertIn(f'name: "{name}"', tools)
        for field in ("takeId", "sceneId", "takeName", "sceneRevision", "digest", "publishedAt"):
            self.assertRegex(tools.split("const publicationOut")[1].split("};")[0], rf"\b{field}\b")
        self.assertIn("/api/package-downloads/${token}", (support.ROOT / "worker/lib/packageDownloads.ts").read_text())
        self.assertIn('{ prefix: "/api/mcp", name: "bearer"', (support.ROOT / "worker/middleware/auth.ts").read_text())

    def test_a_refused_token_never_appears_in_the_message(self):
        for status in (401, 403, 500):
            with self.assertRaises(Refused) as caught:
                self.ask(status, {"error": TOKEN})
            self.assertNotIn(TOKEN, str(caught.exception))

    def test_a_redirect_is_not_followed(self):
        for status in (302, 307, 308):
            Stub.seen.clear()
            with self.assertRaises(Refused):
                self.ask(status, {}, {"Location": f"{self.address}/elsewhere"})
            self.assertEqual([path for path, *_ in Stub.seen], ["/api/mcp"])

    def test_a_certificate_nobody_vouches_for_is_refused_before_the_token_is_sent(self):
        with self.assertRaises(Refused):
            self.ask(body={}, context=None)
        self.assertEqual(Stub.seen, [])

    def test_only_a_plain_https_address(self):
        for address in ("http://localhost", "localhost", "", "ftp://x", "https://", "https://user:pass@x", "https://x/path", "https://x?y"):
            with self.subTest(address), self.assertRaises(Refused):
                api.endpoint(address)
        self.assertEqual(api.endpoint(" https://x.example:8443/ "), "https://x.example:8443/api/mcp")

    def test_an_answer_that_is_not_a_list(self):
        for body in (None, [], {"error": {}}, {"result": {"isError": True}}, {"result": {"structuredContent": {"scenes": [{}]}}}):
            with self.subTest(body), self.assertRaises(Refused):
                self.ask(body=body)

    TAKE = {"takeId": "take_1", "sceneId": "scn", "takeNumber": 2, "takeName": "Opening", "sceneRevision": 7, "publicationId": "pub_x", "digest": "d" * 64, "publishedAt": "2026-12-26T10:00:00.000Z"}

    def takes(self, result):
        Stub.answer = (200, {}, json.dumps({"jsonrpc": "2.0", "id": 1, **result}).encode())
        return api.list_takes(self.address, TOKEN, self.trusted, timeout=5)

    def test_it_lists_published_takes(self):
        self.assertEqual(self.takes({"result": {"structuredContent": {"publications": [self.TAKE]}}}),
                         [{"takeId": "take_1", "sceneId": "scn", "name": "Opening", "revision": 7, "digest": "d" * 64, "publishedAt": self.TAKE["publishedAt"]}])
        self.assertEqual(Stub.seen[0][2]["params"], {"name": "list_publications", "arguments": {}})

    def test_it_says_what_a_token_or_an_older_server_lacks(self):
        with self.assertRaisesRegex(Refused, "may not download takes"):
            self.takes({"result": {"isError": True, "structuredContent": {"error": "no", "details": {"status": 403, "permission": "export"}}}})
        with self.assertRaisesRegex(Refused, "does not offer that"):
            self.takes({"error": {"code": -32602, "message": "Unknown tool: list_publications"}})

    def fetch(self, url=None, data=b"zip", status=200, headers=None):
        Stub.answer = (200, {}, json.dumps({"result": {"structuredContent": {**self.TAKE, "download": {"url": url or f"{self.address}/api/package-downloads/signed.link", "expiresAt": "x"}}}}).encode())
        Stub.download = (status, headers or {}, data)
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.path = Path(folder.name) / "take.zip"
        api.download_take(self.address, TOKEN, "take_1", self.path, self.trusted, timeout=5)
        return self.path.read_bytes()

    def test_it_downloads_a_take_without_sending_the_token(self):
        self.assertEqual(self.fetch(), b"zip")
        self.assertEqual(Stub.seen[0][2]["params"], {"name": "get_publication", "arguments": {"takeId": "take_1"}})
        self.assertEqual(Stub.seen[1][:2], ("/api/package-downloads/signed.link", None))

    def test_a_link_to_anywhere_else_is_not_followed(self):
        port = self.address.rsplit(":", 1)[1]
        for url in ("https://elsewhere.example/api/package-downloads/x", f"http://localhost:{port}/api/package-downloads/x", f"https://a@localhost:{port}/api/package-downloads/x",
                    f"https://localhost/api/package-downloads/x", f"{self.address}/api/exports/x", f"{self.address}/api/package-downloads/", f"{self.address}/api/package-downloads/a/b",
                    f"{self.address}/api/package-downloads/x?to=y", "file:///etc/hostname", 5):
            Stub.seen.clear()
            with self.subTest(url), self.assertRaisesRegex(Refused, "not its own"):
                self.fetch(url)
            self.assertEqual(len(Stub.seen), 1)

    def test_a_failed_download_leaves_no_file(self):
        cases = {"refused": {"status": 404}, "cut off": {"headers": {"Content-Length": "99"}, "data": b"cut"}, "larger": {"data": b"123456"}}
        for message, answer in cases.items():
            with self.subTest(message), mock.patch.object(api, "MAX_ZIP", 5), self.assertRaisesRegex(Refused, message):
                self.fetch(**answer)
            self.assertFalse(self.path.exists())
        with self.assertRaises(Refused):
            self.fetch(status=302, headers={"Location": f"{self.address}/elsewhere"})
        self.assertNotIn("/elsewhere", [path for path, *_ in Stub.seen])

    def test_a_token_that_would_add_a_header(self):
        for token in ("", "a b", "a\r\nX: y", "é"):
            with self.subTest(token), self.assertRaises(Refused):
                api.list_scenes(self.address, token, self.trusted)


if __name__ == "__main__":
    unittest.main()
