# Film continuity and editorial exchange

A saved Film shot can carry a set of stable performer, prop and eyeline object IDs, an optional LED wall, a rational frame range, notes and an artist focus override. Previs writes `previs/shot-board.json` when the saved shots have continuity metadata. Each record pins its dependent camera, selected mark positions and LED source. The board reports unresolved objects and does not treat a thumbnail reference as a final image. The 1,920-column LED check measures the centre line, excluding set occlusion and other sensor rows.

USD assigns distinct prim names and retains source camera names and IDs. The film plan uses the authored focus distance up to the sheet's existing maximum and draws the dashed focus line to scale. OpenUSD 26.11 reopened Cam, Cam_3 and Cam_2, while the source labels remained Cam, Cam and Cam_2. Independent PDF vector inspection measured the 0.5 m focus lines as 10 mm at 1:50. The synthetic 50 mm, 36 mm, 16:9 case misses 32 centre-line columns at 39° and none at 40°. Moving a linked mark changes only that shot's dependency digest.

## Cut-only OTIO package

The descriptor binds the take ID, revision, digest, integer source frames, rational rate, approved media and before/after handles. Integral rates are stored as exact numerator/denominator pairs. The OTIO adapter also uses its native numeric rate fields. Frame labels are integer source identities. This profile does not author SMPTE drop-frame display labels.

The writer checks the original requested range before looking at either the declared interval or the actual media files. It embeds relative image-sequence references and linked 48 kHz WAV cuts. Audio start, signed offset and duration are tracked in sample units. Absolute frame boundaries generate sample boundaries without summing rounded per-frame durations. Scene-linear EXR and review proxy references have separate roles. This release does not encode EXR, apply transitions, implement retiming or open desktop NLE project formats. For nonmatching rates the operator must choose a policy. Keep duration requires alignment to an integer destination frame. Keep frame count across unequal rates requires a speed change and is held.

```sh
node --import tsx scripts/receiving/editorial-fixture.ts /tmp/editorial 30000 1001
node --import tsx script/export-otio.ts /tmp/editorial/plan.json /tmp/editorial/package TRUSTED_PLAN_SHA256
mv /tmp/editorial/package /tmp/editorial-relocated
python -I scripts/receiving/check_editorial.py /tmp/editorial-relocated/edit.otio /path/to/ffmpeg
```

OpenTimelineIO 0.18.1 reopened and reserialized each relocated package. FFmpeg 7.1 decoded A1005, A1052, B2005 and B2052 at timeline frames 0, 47, 48 and 95 at 24/1, 2997/100 and 30000/1001. The independent WAV reader recovered the separately offset impulses at source samples 111 and 117. Each timeline contains 96 cut frames and checks 112 required picture files. Reducing B's declaration by four or removing the four files from a full declaration prevents issuance at frame 2053. No desktop NLE import or actual EXR and display verification was run. The two handle controls were motivated by [the #564 receiver discussion](https://github.com/Scenographist/scenographist/issues/564#issuecomment-7759855028).
