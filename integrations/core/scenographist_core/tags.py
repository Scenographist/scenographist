"""An object id as an Unreal tag. Unreal ignores case in names, and an id may hold any character."""
import re


def write(kind, value):
    text = re.sub(r"[^a-z0-9_-]", lambda m: "".join(f"%{b:02x}" for b in m[0].encode("utf-8")), value)
    return f"scenographist.{kind}={text}"


def read(kind, tags):
    """The value of the one tag of this kind, or None."""
    start = f"scenographist.{kind}="
    found = {str(t).lower()[len(start):] for t in tags if str(t).lower().startswith(start)}
    if len(found) != 1:
        return None
    return re.sub(r"(?:%[0-9a-f]{2})+", lambda m: bytes.fromhex(m[0].replace("%", "")).decode("utf-8", "replace"), found.pop())
