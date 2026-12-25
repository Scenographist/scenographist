# Review a frozen STEP handoff

In Studio, open **Takes** and select the saved take you want to hand off. **STEP handoff** identifies the take revision, the visible CAD occurrences and the eligible recipe definitions. Repeated occurrences can share one definition even when their display names match.

The ZIP contains three separate files. `assembly.step` carries assembly geometry in Z-up millimetres. `recipe.json` carries the editable source recipe. `manifest.json` ties the geometry and recipe back to the frozen revision and its stable IDs. The handoff reports **Unreviewed** for independent readback of the selected take.

An unsupported occurrence names the part, its ID and the reason the assembly cannot be downloaded. Use **View source** to open **Source features** and focus the occurrence's frozen feature IDs when they are available. To retrieve a previously valid package, select its take and choose **Download STEP package**. Fixing a part in the working scene requires saving a new take before exporting the revised assembly.

The download and source controls are available by keyboard and touch. Within the handoff, a supported take offers **Download STEP package** followed by **Source features**. An unsupported take offers **View source** before the disclosure. The source control stays in the Takes panel. The download saves a ZIP through the browser.

- The supported drilled pair shares one definition across two occurrences. [Desktop, 1440 × 900](evidence/frozen-step-handoff/desktop.png)
- The unsupported custom panel is named and its source row has focus. [Phone, 390 × 844](evidence/frozen-step-handoff/phone.png)
