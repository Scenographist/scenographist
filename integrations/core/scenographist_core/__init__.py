"""What the Blender and Unreal importers share. Standard library only: nothing here imports an editor."""

VERSION = "0.1.0"


class Refused(Exception):
    """Nothing was changed. The message is a sentence for the person at the editor."""
