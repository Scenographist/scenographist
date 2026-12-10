# Bonsai run sheet: contract scene IFC (#148)

**Blank until an approved Bonsai run fills the receiver columns. Not receiver evidence.**

- Scene `validation-reference` revision 7, `scene-snapshot.json` SHA-256 `411f17b34e8725a0adc7f18a03b9f7a54a66c32f8f905be7365bfa7e8f443a9d`
- IFC `scene.ifc` (IFC4), SHA-256 `92102703a5b606044144b7ee3821e982a36ddf87926d06f8b767f902e47d5898`
- File values: IfcOpenShell 0.9.0.post1 (entities only, no geometry kernel). Units in the file: AREAUNIT SQUARE_METRE, LENGTHUNIT METRE, PLANEANGLEUNIT RADIAN, VOLUMEUNIT CUBIC_METRE

## Run conditions (fill in)

| Field | Value |
| --- | --- |
| Date (UTC) | unknown |
| Blender version and build | unknown (approved: bpy 5.3.1) |
| Bonsai version, release URL and SHA-256 | unknown |
| Headless or UI | unknown |
| Import call and options | unknown (default options) |
| Blender unit scale and length unit | unknown |

## Objects

| Scene id | IFC class / Name (GlobalId) | Expected label (assumes Bonsai's `IfcClass/Name` naming; a run must confirm) | Expected world centre (m, Z-up) | Expected local up / X | Received label | Received centre | Received axes | Present? |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `deck` | IfcBuildingElementProxy / "Deck" (`3njiZQjEHy7_eJtVYHDU69`) | `IfcBuildingElementProxy/Deck` | (0.0000, 0.0000, 0.2000) | (0.0000, -0.0000, 1.0000) / (1.0000, -0.0000, 0.0000) | unknown | unknown | unknown | unknown |
| `flat` | IfcBuildingElementProxy / "Flat" (`1hVRsmql7l8yLAcTQtn7D9`) | `IfcBuildingElementProxy/Flat` | (-3.0000, 1.5000, 1.9000) | (-0.4327, -0.2802, 0.8569) / (0.7912, -0.5736, 0.2120) | unknown | unknown | unknown | unknown |
| `chair` | IfcBuildingElementProxy / "Chair, \"café\"\rrow (visual only)" (`0ZgYQOWxoaxaKh5u_n3gzL`) | `IfcBuildingElementProxy/Chair, \"café\"\rrow (visual only)` | (2.0000, -1.0000, 0.8500) | (0.0000, -0.0000, 1.0000) / (1.0000, -0.0000, 0.0000) | unknown | unknown | unknown | unknown |
| `lx1` | IfcBuildingElementProxy / "LX1" (`2EMRZE_cV3MCKZij_Za2Wr`) | `IfcBuildingElementProxy/LX1` | (0.0000, 2.0000, 7.0000) | (0.0000, -0.0000, 1.0000) / (0.9659, 0.2588, 0.0000) | unknown | unknown | unknown | unknown |
| `f1` | IfcBuildingElementProxy / "Profile 1" (`03sIi6dz2IZMMxH_PYw1Kf`) | `IfcBuildingElementProxy/Profile 1` | (-2.8978, 1.2235, 7.0000) | (0.0000, -0.0000, 1.0000) / (1.0000, -0.0000, 0.0000) | unknown | unknown | unknown | unknown |
| `f2` | IfcBuildingElementProxy / "Mover 2" (`02sIbp38lLG_J3Qzs1OoSb`) | `IfcBuildingElementProxy/Mover 2` | (0.9659, 2.2588, 7.0000) | (0.0000, -0.0000, 1.0000) / (1.0000, -0.0000, 0.0000) | unknown | unknown | unknown | unknown |
| `cam` | IfcBuildingElementProxy / "Camera A" (`3W8AVEkKVZF7eZSqz4$9nf`) | `IfcBuildingElementProxy/Camera A` | (0.0000, -8.0000, 1.6000) | (0.0000, -0.0000, 1.0000) / (1.0000, -0.0000, 0.0000) | unknown | unknown | unknown | unknown |
| `chair-copy` | IfcBuildingElementProxy / "Chair, \"café\"\rrow (visual only)" (`2mebq_XQnkAKQhC$gkrT$X`) | `IfcBuildingElementProxy/Chair, \"café\"\rrow (visual only)` | (4.0000, -1.0000, 0.8500) | (0.0000, -0.0000, 1.0000) / (1.0000, -0.0000, 0.0000) | unknown | unknown | unknown | unknown |
| `wedge` | IfcBuildingElementProxy / "Ramp" (`1ddLW5ZIWzYiPg0jP6wl5v`) | `IfcBuildingElementProxy/Ramp` | (-5.0000, -3.0000, 1.0000) | (0.0000, -0.0000, 1.0000) / (1.0000, -0.0000, 0.0000) | unknown | unknown | unknown | unknown |
| `hidden` | not in the IFC (hidden) | must be absent | n/a | n/a | n/a | n/a | n/a | unknown (must be no) |

## Measurements only a Bonsai run can give

- The object label Bonsai shows, especially for the chair name with a comma, quotes, `é` and a carriage return.
- Whether the `(visual only)` proxies are distinguishable from authored boxes in Bonsai's class and property panels.
- The world position and axes after import, including any false-origin or georeference offset Bonsai applies.
- Bonsai's unit scale on import, and the length unit it shows.
- That `hidden` is absent, and that the generated chair's own mesh is absent (only its 8-vertex box proxy may appear).
- The `SourceParentId` property on `flat` (parent `deck`) in Bonsai's property panel, and the outliner nesting.
