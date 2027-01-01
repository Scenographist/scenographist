# Scenographist for Unity

**Not yet opened in Unity.** No editor has loaded this package and no compiler has read its C#. The cases its planning rules must pass are run in Python only.

1. In the Package Manager, choose **Add package from disk** and pick `package.json`. Unity then makes the `.meta` files, which this folder does not have yet.
2. Open the scene to import into and save it.
3. Choose **Tools > Scenographist > Import engine pack**, then the Unity engine pack and its receipt. Choose **Check** to see what would change.

It imports an engine pack made for Unity 6 through glTFast, adds a collider for each collision piece to the object with the same id, and makes a LOD group from the detail levels the manifest lists. The manifest does not say when to switch between levels, so those distances are this package's own. Each object carries its id and the pack's digest on a component. A newer pack updates objects by id. The record of the last import is saved with the Unity scene.

It does not sign in, download packs or write a return file. The steps for a first run are in `docs/professional-apps.md`.
