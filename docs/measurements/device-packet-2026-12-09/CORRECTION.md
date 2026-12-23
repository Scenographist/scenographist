# Correction, 10 December 2026

The phone and tablet records in this folder (`pixel-7-emulated`, `iphone-15-size-chromium`, `ipad-pro-11-size-chromium`) were measured at a desktop-width frame, about 980 CSS px. The collector page (`/api/health`) is JSON and has no viewport meta, so a mobile browser laid it out, and the measured frame inside it, at the default desktop width. The tablet frame was 980 px too, not 834.

They are kept as recorded and superseded by [`../device-packet-2026-12-10/`](../device-packet-2026-12-10/), which was taken after the collector began adding the app's viewport meta (frames at 412, 393 and 834 CSS px). `desktop-1440` is not affected. None of these are physical-device rows.
