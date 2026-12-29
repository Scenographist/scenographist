# Material mappings

Every surface and light value that the glTF and USD exports write, for #568. `worker/test/material-mappings.test.ts` compares the first two tables with what the writers write, so a new input fails the test until it has a row.

A palette entry has a colour (sRGB hex), a roughness and a metalness. They are preview values. They are not a paint, a fabric or any other stock specification.

## glTF

Written to `materials[]` of the layout, engine and native part files. Read in Blender 5.3.1: `check_gltf_materials.py` finds the same colour, roughness and metalness on each material, and the same material ID.

```bash
node --import tsx scripts/receiving/gltf-materials-fixture.ts /tmp/materials.glb
python -I scripts/receiving/check_gltf_materials.py /tmp/materials.glb --self-test
```

| Input | From | Role | Units | Colour space | Approximation |
| --- | --- | --- | --- | --- | --- |
| `pbrMetallicRoughness.baseColorFactor` | Palette colour | Base colour | 0 to 1 for each channel, alpha always 1 | Linear Rec. 709, decoded from sRGB | One flat colour for each material. An object with no material is a fixed grey: one for exact objects, another for visual only. A native part is always a fixed grey. |
| `pbrMetallicRoughness.metallicFactor` | Palette metalness | Metalness | 0 to 1 | Data | An authored preview value. 0 where there is no palette entry. |
| `pbrMetallicRoughness.roughnessFactor` | Palette roughness | Roughness | 0 to 1 | Data | An authored preview value. Without a palette entry it is fixed: 0.85 for a layout object, 0.8 for a native part. |

glTF files hold no lights. The engine manifest lists the authored aim, beam and colour of each fixture, with its intensity as `null`.

## USD

`looks.usda` is written in the `look-v1` profile only. The light inputs and `displayColor` are written in every Previs export. Read in OpenUSD 26.11 by `check_usd_look.py`: the three material inputs, the light's colour and its cone angle. The rest have not been read back.

| Input | From | Role | Units | Colour space | Approximation |
| --- | --- | --- | --- | --- | --- |
| `inputs:diffuseColor` | Palette colour | Base colour | 0 to 1 for each channel | Linear Rec. 709, decoded from sRGB | One flat colour for each material |
| `inputs:roughness` | Palette roughness | Roughness | 0 to 1 | Data | An authored preview value |
| `inputs:metallic` | Palette metalness | Metalness | 0 to 1 | Data | An authored preview value |
| `primvars:displayColor` | Palette colour | Viewport colour | 0 to 1 for each channel | Linear Rec. 709, decoded from sRGB | Colour only. An object with no material is a fixed grey. |
| `inputs:color` | Fixture colour | Light colour | 0 to 1 for each channel | Linear Rec. 709, decoded from sRGB | Not a gel or a spectrum. Four decimals outside `look-v1`. |
| `inputs:intensity` | Fixed at 1000 | Light brightness | UsdLux intensity, not a measured output | Data | The same for every fixture. It says nothing about the real one. |
| `inputs:radius` | Fixed at 5 | Light size | Centimetres | Data | The same for every fixture |
| `inputs:shaping:cone:angle` | Half the fixture's beam angle | Beam edge | Degrees from the axis | Data | A round cone |
| `inputs:shaping:cone:softness` | Fixture type | Beam edge | 0 to 1 | Data | 0.05 for a profile, 0.4 for any other type |

## Textures

The exports write no textures of their own. A generated or uploaded model is copied as it is, and keeps its own textures and materials. A palette material that is set on one of its parts is not baked into the copy. The engine manifest states how each texture role is to be read, as the [glTF 2.0 specification](https://registry.khronos.org/glTF/specs/2.0/glTF-2.0.html#materials) does:

| Texture role | Read as |
| --- | --- |
| `baseColor` | `srgb` |
| `emissive` | `srgb` |
| `normal` | `linear_data` |
| `roughness` | `linear_data` |
| `metallic` | `linear_data` |
| `occlusion` | `linear_data` |

## Not supported

- **MaterialX:** no export writes it.
- **Display transform:** these files hold scene-linear values and no display transform, so the engine manifest records `ocioConfigDigest: null`.
- **Unity and Unreal:** no import has been run. See [the receiver kits](engine-handoff-qualification.md).
- **Measured light and colour:** none of these values comes from a measurement.
