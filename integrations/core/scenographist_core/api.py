"""Lists the scenes a pasted token can read. HTTPS only.

Scenographist accepts a token on /api/mcp and nowhere else (docs/mcp.md). That address has no tool for
takes or their files, so a published take is downloaded in the browser and opened from disk.
"""
import json
import ssl
import urllib.error
import urllib.parse
import urllib.request

from . import Refused

MAX_ANSWER = 4 * 1024 * 1024


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *_):
        return None  # A redirect would carry the token to another address.


def endpoint(address):
    """The one address the token is sent to."""
    parts = urllib.parse.urlsplit((address or "").strip())
    if parts.scheme != "https" or not parts.hostname or parts.username or parts.password or parts.query or parts.fragment or parts.path not in ("", "/"):
        raise Refused("Enter the address of Scenographist as https://, with nothing after the name.")
    return f"https://{parts.netloc}/api/mcp"


def list_scenes(address, token, context=None, timeout=20):
    """[{"id", "title", "revision"}], newest first. The token is never put in a message."""
    url, token = endpoint(address), (token or "").strip()
    if not token or not token.isascii() or any(c.isspace() or not c.isprintable() for c in token):
        raise Refused("Paste a token from Settings in Scenographist.")
    body = json.dumps({"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {"name": "list_scenes", "arguments": {}}}).encode()
    request = urllib.request.Request(url, body, {"Authorization": f"Bearer {token}", "Content-Type": "application/json",
                                                 "Accept": "application/json", "User-Agent": "scenographist-importer"})
    opener = urllib.request.build_opener(_NoRedirect, urllib.request.HTTPSHandler(context=context or ssl.create_default_context()))
    try:
        with opener.open(request, timeout=timeout) as answer:
            data = answer.read(MAX_ANSWER + 1)
    except urllib.error.HTTPError as error:
        error.close()
        if error.code == 401:
            raise Refused("The token was refused. It may have expired or been revoked.") from None
        raise Refused(f"Scenographist answered with error {error.code}.") from None
    except (OSError, ValueError):
        raise Refused("Scenographist could not be reached over a secure connection.") from None
    try:
        if len(data) > MAX_ANSWER:
            raise ValueError
        result = json.loads(data)["result"]
        if result.get("isError"):
            raise Refused("Scenographist refused the request.")
        return [{"id": str(s["id"]), "title": str(s["title"]), "revision": int(s["revision"])}
                for s in result["structuredContent"]["scenes"]]
    except (KeyError, TypeError, ValueError, AttributeError):
        raise Refused("The answer was not a list of scenes.") from None
