"""Lists a person's scenes and published takes with a pasted token, and downloads a take. HTTPS only.

The token is sent to /api/mcp and nowhere else (docs/mcp.md). A take is downloaded through a link that
the server makes for ten minutes. The link works without the token, so the token is not sent with it.
"""
import http.client
import json
import os
import ssl
import urllib.error
import urllib.parse
import urllib.request

from . import Refused
from .package import MAX_BYTES

MAX_ANSWER = 4 * 1024 * 1024
MAX_ZIP = MAX_BYTES + 16 * 1024 * 1024  # The files, and room for the ZIP's own lists.
AGENT = "scenographist-importer"
DOWNLOADS = "/api/package-downloads/"
UNREACHED = "Scenographist could not be reached over a secure connection."


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *_):
        return None  # A redirect would carry the token to another address.


def _opener(context):
    return urllib.request.build_opener(_NoRedirect, urllib.request.HTTPSHandler(context=context or ssl.create_default_context()))


def endpoint(address):
    """The one address the token is sent to."""
    parts = urllib.parse.urlsplit((address or "").strip())
    if parts.scheme != "https" or not parts.hostname or parts.username or parts.password or parts.query or parts.fragment or parts.path not in ("", "/"):
        raise Refused("Enter the address of Scenographist as https://, with nothing after the name.")
    return f"https://{parts.netloc}/api/mcp"


def _ask(address, token, tool, arguments, context, timeout):
    """One tool's answer. The token is never put in a message."""
    url, token = endpoint(address), (token or "").strip()
    if not token or not token.isascii() or any(c.isspace() or not c.isprintable() for c in token):
        raise Refused("Paste a token from Settings in Scenographist.")
    body = json.dumps({"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {"name": tool, "arguments": arguments}}).encode()
    request = urllib.request.Request(url, body, {"Authorization": f"Bearer {token}", "Content-Type": "application/json",
                                                 "Accept": "application/json", "User-Agent": AGENT})
    try:
        with _opener(context).open(request, timeout=timeout) as answer:
            data = answer.read(MAX_ANSWER + 1)
    except urllib.error.HTTPError as error:
        error.close()
        if error.code == 401:
            raise Refused("The token was refused. It may have expired or been revoked.") from None
        raise Refused(f"Scenographist answered with error {error.code}.") from None
    except (OSError, ValueError, http.client.HTTPException):
        raise Refused(UNREACHED) from None
    try:
        if len(data) > MAX_ANSWER:
            raise ValueError
        answer = json.loads(data)
        if (answer.get("error") or {}).get("code") == -32602:
            raise Refused("This Scenographist does not offer that to add-ons yet.")
        result = answer["result"]
        if result.get("isError"):
            if ((result.get("structuredContent") or {}).get("details") or {}).get("permission") == "export":
                raise Refused("This token may not download takes. In Settings, make one that may make export packages and download them.")
            raise Refused("Scenographist refused the request.")
        return result["structuredContent"]
    except (KeyError, TypeError, ValueError, AttributeError):
        raise Refused("The answer from Scenographist could not be read.") from None


def _rows(answer, key, fields):
    try:
        return [{name: kind(row[source]) for name, (source, kind) in fields.items()} for row in answer[key]]
    except (KeyError, TypeError, ValueError):
        raise Refused("The answer from Scenographist could not be read.") from None


def list_scenes(address, token, context=None, timeout=20):
    """[{"id", "title", "revision"}], newest first."""
    return _rows(_ask(address, token, "list_scenes", {}, context, timeout), "scenes",
                 {"id": ("id", str), "title": ("title", str), "revision": ("revision", int)})


def list_takes(address, token, context=None, timeout=20):
    """Published takes, newest first. The token needs the export permission."""
    return _rows(_ask(address, token, "list_publications", {}, context, timeout), "publications",
                 {"takeId": ("takeId", str), "sceneId": ("sceneId", str), "name": ("takeName", str),
                  "revision": ("sceneRevision", int), "digest": ("digest", str), "publishedAt": ("publishedAt", str)})


def _link(address, answer):
    """The download address, only when it is on the server that was asked."""
    try:
        url = answer["download"]["url"]
        parts, home = urllib.parse.urlsplit(url), urllib.parse.urlsplit(endpoint(address))
        ours = parts.scheme == "https" and parts.netloc.lower() == home.netloc.lower()
        name = parts.path.removeprefix(DOWNLOADS)
        if not ours or not parts.path.startswith(DOWNLOADS) or not name or "/" in name or parts.query or parts.fragment:
            raise ValueError
        return url
    except (KeyError, TypeError, ValueError, AttributeError):
        raise Refused("Scenographist gave a download address that is not its own. Nothing was downloaded.") from None


def download_take(address, token, take_id, path, context=None, timeout=60):
    """Writes a published take's ZIP to `path`. The caller still checks it with read_take and the listed digest."""
    url = _link(address, _ask(address, token, "get_publication", {"takeId": take_id}, context, timeout))
    request, size, whole = urllib.request.Request(url, headers={"User-Agent": AGENT}), 0, False
    try:
        with _opener(context).open(request, timeout=timeout) as answer, open(path, "wb") as file:
            while block := answer.read(1024 * 1024):
                size += len(block)
                if size > MAX_ZIP:
                    raise Refused(f"The take is larger than {MAX_BYTES // 1024 // 1024} MB.")
                file.write(block)
            if size != int(answer.headers.get("Content-Length") or size):  # A cut-off answer ends without an error.
                raise Refused("The download was cut off. Try again.")
        whole = True
    except urllib.error.HTTPError as error:
        error.close()
        raise Refused("The download link was refused. Try again.") from None
    except (OSError, ValueError, http.client.HTTPException):
        raise Refused(UNREACHED) from None
    finally:
        if not whole and os.path.exists(path):
            os.remove(path)
