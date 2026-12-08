# Lighting interoperability corpus

Original Scenographist test scenes for theatre, concert, immersive exhibition,
architecture and virtual production. No manufacturer geometry or private design
artboards. Source transforms are world-space metres and ZYX Euler degrees;
parentId is organizational. Generated MVR must use local matrices, Z-up and mm.
The architecture scene uses the real lens-arch imperial display preference;
its stored dimensions remain metric.

Generate with `node --import tsx scripts/mvr/generate.ts /tmp/mvr-rigs`.
Run independent checks as described in [the validation record](../../../docs/s08-mvr-validation.md).
The resulting .mvr files are import candidates, not evidence of professional
application compatibility. Generic fixture modes are visual references only.
