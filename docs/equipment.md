# Production equipment (#1147)

Equipment is what a production hires or buys: loudspeakers, projectors, screens, lights, cameras. **Production equipment**, under the mode panels in Studio, offers the same list in every scene type.

## Kinds

| Kind | Settings | Read off the object |
| --- | --- | --- |
| `loudspeaker` | Type, angle across, angle up and down (both may be unknown) | Pattern width and height at 10 m |
| `projector` | Shortest, longest and set throw ratio, image shift, pixels, lumens (may be unknown) | Image size at 10 m |
| `projection_surface` | Screen, gauze or scenery; projected from the front, behind or either side | |
| `led_screen` | Cabinet size and cabinet pixels (pixels may be unknown) | Cabinet count, total pixels, pitch |
| `truss` | Tower or corner; square, triangle or flat section | |
| `rigging_point` | None | |
| `hoist` | Type, one to four rigging points, what it lifts | Line lengths, lean, angle between legs |
| `distribution` | Power distro, dimmer, network node or console; power outlets (may be unknown) | Cables in and out |
| `standing_area` | Section, people a square metre, eye height | People drawn |
| `cable` | Type, start, end, route height, allowance | Length, faults, total for its type |

The palette also places the older kinds: camera, curved LED wall, lighting bar, truss, hung light and seating. Their settings did not change. A straight truss is still a lighting position, because lights hang on that and move with it.

## Rules

- **Size and place are stored once,** on the object. Settings never repeat them. An LED screen resized to 4.2 m says that this is not a whole number of 0.5 m cabinets; it does not round.
- **Front is local +Z.** A lens or horn sits in the middle of the front face. A projector's right is what it would see on its right.
- **Throw ratio** is lens distance divided by image width. Shift is a share of the image: +50% up moves it by half its height.
- **Settings carry `version: 1`** and are flat, so the comparison of two takes can name what changed.
- **Figures have a source.** They start as `generic` placeholders. `supplied` and `measured` need a reference.
- **Shapes are made by our code.** No maker's model, name or figure is used.
- **Playing area:** everything except screens may stand outside it. Screens must fit inside.
- **Dress this blockout** skips these kinds, so no credits are spent on them.

## Projected image (#1149)

Studio draws a line-up pattern wherever a visible projector's light lands: 16 × 9 squares, a frame, and a different colour in each quarter. Lit patches are dimmed first so the pattern shows under Studio's own light. Where two images overlap, the light adds up. To remove the pattern, hide the projector.

Straight rays leave one point at the lens and stop at the first solid object. Walls keep their openings. A gauze is lit and also lets the light on. A surface set for rear or either-side projection shows the image on both faces.

| Read-out | Meaning |
| --- | --- |
| Lands here, misses | Share of the image on this surface, and the rest |
| Whole image on its plane | Edge lengths of the full image, spill included |
| Keystone | Longer over shorter of the opposite edges |
| Pixel size | Side of a square with one pixel's area, finest to coarsest corner |
| Average light | Lumens over the whole image area |
| Covered, covered twice | Share of a surface that one, or two or more, projectors light |

All of them are estimates:

- An object stops light as its whole box, whatever its drawn shape. Generated models too.
- Lattices, seating blocks, cameras, lights and the curved LED wall do not stop light, and the curved wall shows no image.
- Objects narrower than 1/48 of the image may be missed.
- Lens loss, focus, warping, reflection, ambient light and screen gain are left out.

The code is `shared/equipment/projection.ts`. `throwImage` follows the image forwards, and `reaches` works backwards from a point. The tests hold each against the other.

## Loudspeaker coverage and sources (#1148)

Each loudspeaker with angles shows its pattern as a net 2 m from the front. **Aim at**, in the Inspector, turns a loudspeaker or projector towards another object. For a light it puts the focus at the object's centre, and the light does not follow if the object moves later; the exact focus numbers stay below it.

**Sound**, under the palette, has two switches and the [sound panel](spatial-sound.md):

- **Show sound sources** draws each placed source as a blue ball, grey when muted. In Plan, a white marker shows the listener, which is the 3D camera.
- **Show loudspeaker coverage on the floor** colours the floor in squares of up to 0.5 m, or larger when the scene is over 40 m across. Yellow is in one loudspeaker's pattern with nothing in between, orange in two or more, and grey is behind something. The label "Geometric only, not acoustic prediction" shows with it, and closing **Sound** hides both.

The angles are nominal and the lines are straight. Level, frequency, reflections and the room are left out. In a room, a pattern has no sharp edge. A square counts by its centre. Objects block as their whole box, except a gauze.

**Link a sound source** makes a source play from the front of a loudspeaker and move with it. Unlinking leaves the source where it is. Changing the loudspeaker's depth later does not move the link point. If the loudspeaker is removed, the source stops and says so.

The code is `shared/equipment/coverage.ts` and `client/src/components/sound/studio-sound.tsx`.

## Truss, rigging and cables (#1151)

Everything here is for planning only. It is not a rigging, structural or electrical check. No load, strength or current is worked out: that waits for [#1190](https://github.com/Scenographist/scenographist/issues/1190).

- **Truss** is drawn as tubes inside the object's own size. A straight truss drawn at 0.1 m used to look 0.3 m deep; now it shows its real size.
- **Hoist:** added with an object selected, it goes 0.5 m above that object with a point over it. Two to four points make a bridle. Lines are straight, and moving the load does not move the hoist.
- **Cable:** added with two objects selected, it joins them in that order. It goes from the first object's centre to its route height, along, and up to the second. It can also pass through its own position. Length is that line plus the allowance.
- **Faults a cable reports:** an end that is not chosen or no longer in the scene, both ends on one object, a loop of power cables, and more power cables from a unit than its outlets.

A package for a scene with visible cables holds `rigging/cable-schedule.csv`: one row per cable, then a total for each type. A cable without both ends has no length and is counted as unmeasured. It is a separate file from the Power/AV schedule, which lists devices of an experience plan and needs one.

The code is `shared/equipment/rigging.ts` and `cable-schedule.ts`.

## Lights (#1152)

A light can now carry its output in lumens, a saved level, a field angle, a zoom range, a colour temperature and a gobo. All are optional. A light saved before them keeps its settings and its strength.

- **Beam and field:** light is at half its peak at the beam angle and a tenth at the field angle. Without a field angle the beam is an even cone.
- **Lux at the focus** is the peak divided by distance squared, times the level. It is an estimate, not photometry: lens, colour and dimmer losses are left out.
- **In the 3D view,** lights with lumens compare as their figures say, to one fixed scale. A light without lumens has one generic strength.
- **Gobos** (breakup, window, bars, dots) are drawn by our code. No maker's pattern is used.
- **Shadows:** the four nearest lights that are on cast them, plus up to two more with a gobo, because a gobo needs its shadow map. A gobo beyond that shows as plain light. A device with 16 textures for a surface, the least WebGL 2 allows, gets fewer: four when all of them have gobos. Shadows refresh four times a second.
- **Floor:** light, shadows and gobos show on the floor. Lights used to start 1 m above their fixture; they now start in it, so older scenes look slightly different.
- **Cues:** once a rehearsal has started, the view shows its light levels. At its start, and after it closes, the view shows the saved levels.

A pack names the lights whose new settings its lighting files leave out. Profile files from makers wait for [#1190](https://github.com/Scenographist/scenographist/issues/1190).

The code is `shared/lens/stage/light.ts` and `client/src/components/lens/fixture-light.ts`.

## Standing audience and views of screens (#1153)

A **standing area** is a box on the floor filled with plain figures at a set number a square metre. The first row is at its local -Z edge, towards the stage. The number is what is drawn, never a capacity: crowd safety, exits and access are not checked. Above 3,000 people the area is drawn thinner, and the Inspector says so.

**Sightlines**, in Light mode, now checks standing people as well as seats.

- **Look at** chooses the acting area or a visible screen: projection surface, LED screen or curved LED wall. A screen counts from its picture side only, unless it is projected from either side. The share seen is of 40 even points on the picture.
- **People block the view** treats everyone else as an upright cylinder 0.4 m wide, from the floor to 0.12 m above the eyes.
- **Rig blocks the view** counts bars, trusses, hoists and lights as whole boxes, so a lattice blocks more than it would in life.

Both switches start off, and none of these choices are saved.

## Placing by command or agent (#1154)

The command rail and the MCP server have a tool, `place equipment`, that adds any one component by name with the palette's defaults. Only `type` is required. `shared/equipment/place.ts` decides the rest, with no model:

- A light hangs on the bar or truss in `on`, else the first one, next to the last light or at `along` metres.
- A projector goes square to the surface in `on`, at the distance where its image just fits inside. A rear surface gets it behind.
- `side` puts a loudspeaker or masking leg at the left or right edge as the audience sees it.
- Seating, standing areas, loudspeakers and cameras turn to face the object in `on`.
- A hoist goes over the object in `on`. A cable runs from `on` to `to`.
- `position`, `turn`, `size` and `name` override the defaults. Sizes set by settings, such as a seating block's, are refused.

A piece can belong to one placed earlier in the same request. The preview writes each place into its call, so unchecking a row moves nothing. A light whose bar was unchecked is refused.

Eight stage briefs (`evals/corpus/stage-briefs.ts`) check in CI that the authored rules turn equipment words into typed, laid-out kinds. They were written with those rules, so they guard against regressions and do not measure quality. How well a model uses the tool has not been measured.

## Tags

An experience plan can tag a box as equipment. A box tagged projection, audio, LED screen, or audio and video offers the typed kinds it may stand for. The change keeps the object's ID, size, place and tag, and is one undo. A box with a generated model, parts or a lock gets no offer.

## Exports

Cables are not drawn in any format, and the pack notes say so. Every format writes the other kinds as plain boxes at their real size and place, with the object ID where the format has one.

The type and settings travel as our own data (#1156), one `scenographist.equipment/v1` record per object:

| File | Where |
| --- | --- |
| glTF layout | `extras.equipment` on the object's node |
| USD layout and lights | `scenographist:equipment` on the prim, as JSON |
| MVR | `equipment` on the object's `SourceObject` in UserData |
| Take manifest | `equipment` on the object |

- A light has a record only when it uses a setting from #1152. Files of scenes without equipment are unchanged.
- In glTF and USD a cable is a place with a record and nothing drawn. In MVR each piece is a `SceneObject` with a plain box at its real size; cables and people are left out, and a scene with no lights still has no MVR.
- `shared/equipment/record.ts` reads the records back and refuses one that its kind's schema does not accept.
- DXF, IFC and the drawings carry no settings. Other applications may drop the data. Blender's USD import drops `scenographist:*` attributes (#174).

OpenUSD 26.11 and pymvr 1.0.7 read every record, place and body size from a scene with one of each. The MVR schema file was not available to check against, and no lighting or 3D application has opened these files. Those checks need a person with the software:

| Application | Check |
| --- | --- |
| A lighting visualiser that reads MVR | Boxes appear at the right place, turn and size, and the lights still patch |
| Blender, Unreal or Unity | The layout opens, and whether the settings survive as custom data |

## Component inventory (#1156)

Under **Production equipment**, the inventory lists every component, whether the 3D view draws it, and what a final render would do. A type with no shape of its own is flagged. A final render refuses stand-ins, so a piece with no exact shape or model of its own is listed as needing one, with the reason.

## Exact shapes (#1157)

`shared/equipment/exact.ts` says which exact shape stands for each component, or why there is none. The shapes come from `shared/native/production.ts`: closed meshes in metres, worked out from the piece's own settings. They are first-party, and no third-party model or data is used.

| Component | Exact shape |
| --- | --- |
| Truss, tower and corner | Tubes at the section drawn in the 3D view |
| Lighting bar | A 48 mm pipe |
| Border and leg | A flat panel at its size |
| Projection screen and scenery | A flat panel at its size |
| LED screen | One box a cabinet, when whole cabinets fill it |
| Curved LED wall | A curve with its picture face on the surface the camera check uses |
| Seating | A seat under each eye point, and a tier for each raised row |
| Gauze | None: the still renderer has no see-through material |
| Loudspeaker, projector, light, hoist, power, control and people | None: models wait for [#1190](https://github.com/Scenographist/scenographist/issues/1190) |

- No setting gives the pipe diameter (48 mm), the seat back height (0.85 m) or the thickness of a curved LED wall (0.1 m). These are drawing values, not product data.
- `exactRig` turns a scene into one native composition, which the take compiler accepts, and lists every piece that would stop a final render. **Render still** on a take shows that list. No final render is offered in the product yet.
- A composition holds up to 64 shapes, 256 pieces and 200,000 triangles. Beyond that a piece is refused with that reason.
- The glTF, USD and MVR files still write equipment as plain boxes.

**Native assets → Production shapes** adds the same shapes by hand, with a drape, a cyclorama and a deck as well. See [Native starter assets](native-starter.md).

## Not covered

- Sound level, room coverage and hearing safety.
- Measured brightness, focus, keystone correction and lens choice.
- Weight, rigging, power and heat.

## Add a kind

1. Name it in `shared/equipment/kinds.ts`.
2. Add its settings to `shared/equipment/schema.ts`.
3. Add its label, starting size and notice to `shared/equipment/catalogue.ts`.
4. Add its shape and Inspector section in `client/src/components/equipment/`.
5. List what makes it a different product in `shared/revision-components.ts`.

## Rollback

A scene that holds one of these kinds, or a light with one of the #1152 settings, cannot be read by a build without them. Before rolling back past this change, remove the new objects or keep `shared/equipment/schema.ts` in the older build. Scenes without them are not affected, and there is no migration.
