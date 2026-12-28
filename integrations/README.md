# Importers for Blender, Unreal and Unity

What each one does, what it does not carry and how to qualify it is in [docs/professional-apps.md](../docs/professional-apps.md).

- `core/`: the shared Python. It reads and checks a package and plans a re-import. It imports neither `bpy` nor `unreal`.
- `blender/`: the Blender extension. Run in Blender 5.3.1.
- `unreal/`: the Unreal Engine plugin. Not yet opened in Unreal.
- `unity/`: the Unity package, in C#. Not yet opened in Unity.
- `build.py`: puts the core into the Blender and Unreal folders and writes one ZIP for each application. It uploads nothing.

```sh
python3 -m unittest discover -s integrations/core/tests
python3 integrations/build.py OUT
```

The planning rules exist twice, in Python (`core/scenographist_core/plan.py`) and in C# (`Editor/Core/Plan.cs`). Both read the same cases from `PlanVectors.json`. Python runs them in CI. Nobody has run the C# yet.
