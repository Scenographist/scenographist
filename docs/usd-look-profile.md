# USD look profile

Create a Previs export with `{"kind":"previs","options":{"usdProfile":"look-v1"}}` to use preview surface material bindings and named identity groups. The profile is stored with the export request. The default request retains its historical files and bytes.

The root composes a separate `previs/looks.usda` layer. Objects bind preview materials by stable palette ID. Duplicate display labels and IDs that sanitize to the same prim name remain distinct. The logical hierarchy uses identity groups so a parent's box scale cannot move or resize its children. Positions are still expressed in centimetres in the right-handed Y-up USD stage. The preview shader stores linear diffuse RGB, roughness and metallic values. See the [UsdPreviewSurface specification](https://openusd.org/release/spec_usdpreviewsurface.html). [Material mappings](material-mappings.md) lists every input with its units, colour space and approximation.

The existing camera and generated asset reference layers retain their established behavior. Lights retain authored focus and beam and linearized colour, with a declared preview-only photometry basis. The profile does not bake provider textures, model a calibrated source, choose an OCIO config or issue a receiver approval.

```sh
node --import tsx scripts/receiving/usd-look-fixture.ts /tmp/usd-look
mv /tmp/usd-look /tmp/usd-look-relocated
python -I scripts/receiving/check_usd_look.py /tmp/usd-look-relocated --self-test
```

OpenUSD 26.11 composed all four relocated layers, resolved the two distinct shader bindings, preserved their exact world positions in centimetres, and read a linear 0.2158605 channel from the authored sRGB grey. It read the light's 13-degree half-angle as a preview parameter. The oracle rejected a wrong material binding, displaced child, raw-data interpretation of the sRGB grey and missing looks layer. [Exact layer digests and results](receiving/2026-12-21-usd-look.json)
