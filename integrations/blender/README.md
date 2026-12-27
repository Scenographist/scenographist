# Scenographist for Blender

Run in Blender 5.3.1 on 26 December 2026 with made-up scenes: [record](../../docs/receiving/2026-12-26-blender-extension.json). No other Blender version was tried.

1. Build the ZIP: `python3 integrations/build.py OUT --blender-license SPDX:...`. Blender needs a licence line. The licence is not chosen yet (#1311).
2. In Blender, install the ZIP from disk. Open the sidebar in the 3D view and choose **Scenographist**.
3. In Studio, publish a take and choose **Download file drop**. In Blender, choose **Open a published take**. Nothing changes until you choose **Import**.
4. After editing, choose **Save a return file** and load it in **Review return** in Studio.

**List my scenes** needs an address and a token in the extension's preferences, and online access turned on in Blender. The token is kept in Blender's own preferences file as plain text. It can list scenes. It cannot list or download takes.

To test it, from the repository root:

```sh
python -m pip install --require-hashes -r scripts/receiving/requirements.lock
npx tsx scripts/receiving/importer-fixture.ts FIXTURES
python integrations/blender/tests/run_blender.py FIXTURES OUT
```
