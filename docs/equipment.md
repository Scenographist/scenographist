# Production equipment (#1147)

Equipment is what a production hires or buys: loudspeakers, projectors, screens, lights, cameras. **Production equipment**, under the mode panels in Studio, offers the same list in every scene type.

## Kinds

| Kind | Settings | Read off the object |
| --- | --- | --- |
| `loudspeaker` | Type, angle across, angle up and down (both may be unknown) | Pattern width and height at 10 m |
| `projector` | Shortest, longest and set throw ratio, image shift, pixels, lumens (may be unknown) | Image size at 10 m |
| `projection_surface` | Screen, gauze or scenery; projected from the front, behind or either side | |
| `led_screen` | Cabinet size and cabinet pixels (pixels may be unknown) | Cabinet count, total pixels, pitch |

The palette also places the older kinds: camera, curved LED wall, lighting bar, truss, hung light and seating. Their settings did not change.

## Rules

- **Size and place are stored once,** on the object. Settings never repeat them. An LED screen resized to 4.2 m says that this is not a whole number of 0.5 m cabinets; it does not round.
- **Front is local +Z.** A lens or horn sits in the middle of the front face. A projector's right is what it would see on its right.
- **Throw ratio** is lens distance divided by image width. Shift is a share of the image: +50% up moves it by half its height.
- **Settings carry `version: 1`** and are flat, so the comparison of two takes can name what changed.
- **Figures have a source.** They start as `generic` placeholders. `supplied` and `measured` need a reference.
- **Shapes are made by our code.** No maker's model, name or figure is used.
- **Playing area:** loudspeakers and projectors may stand outside it. Screens must fit inside.
- **Dress this blockout** skips these four kinds, so no credits are spent on them.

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

Each loudspeaker with angles shows its pattern as a net 2 m from the front. **Aim at**, in the Inspector, turns a loudspeaker or projector towards another object.

**Sound**, under the palette, has two switches and the [sound panel](spatial-sound.md):

- **Show sound sources** draws each placed source as a blue ball, grey when muted. In Plan, a white marker shows the listener, which is the 3D camera.
- **Show loudspeaker coverage on the floor** colours the floor in squares of up to 0.5 m, or larger when the scene is over 40 m across. Yellow is in one loudspeaker's pattern with nothing in between, orange in two or more, and grey is behind something. The label "Geometric only, not acoustic prediction" shows with it, and closing **Sound** hides both.

The angles are nominal and the lines are straight. Level, frequency, reflections and the room are left out. In a room, a pattern has no sharp edge. A square counts by its centre. Objects block as their whole box, except a gauze.

**Link a sound source** makes a source play from the front of a loudspeaker and move with it. Unlinking leaves the source where it is. Changing the loudspeaker's depth later does not move the link point. If the loudspeaker is removed, the source stops and says so.

The code is `shared/equipment/coverage.ts` and `client/src/components/sound/studio-sound.tsx`.

## Tags

An experience plan can tag a box as equipment. A box tagged projection, audio, LED screen, or audio and video offers the typed kinds it may stand for. The change keeps the object's ID, size, place and tag, and is one undo. A box with a generated model, parts or a lock gets no offer.

## Exports

Every format writes these kinds as plain boxes at their real size and place, with the object ID where the format has one. The type and settings are not in the files, and the pack notes say so. Carrying them is [#1156](https://github.com/Scenographist/scenographist/issues/1156).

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

A scene that holds one of these kinds cannot be read by a build without them. Before rolling back past this change, remove the new objects or keep `shared/equipment/schema.ts` in the older build. Scenes without them are not affected, and there is no migration.
