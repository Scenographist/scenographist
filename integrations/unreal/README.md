# Scenographist for Unreal Engine

**Not yet opened in Unreal.** No editor has loaded this plugin. Its rules are tested in plain Python, and its calls to Unreal have only met a stand-in written for the tests.

1. Run `python3 integrations/build.py OUT` and unpack `scenographist-unreal.zip` into the project's `Plugins` folder.
2. Turn on the plugin and restart the editor. Save the level first.
3. Choose **Tools > Import from Scenographist**, then the Unreal engine pack and its receipt.

It imports an engine pack made for Unreal Engine 5, places each object by its manifest, adds the collision pieces to the object with the same id, and adds the detail levels the manifest lists. Each actor carries the object's id and the pack's digest as tags. A newer pack updates actors by id. The record of the last import is in the project's `Scenographist` folder.

It does not sign in, download packs or write a return file. The steps for a first run are in [docs/professional-apps.md](../../docs/professional-apps.md).
