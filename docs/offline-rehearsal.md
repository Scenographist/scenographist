# Offline cue rehearsal

The Studio rehearsal dock freezes when the page becomes hidden or the display clock stalls. Returning to the page does not release pending cues. The operator uses **Resume rehearsal** to continue from the last rendered time. The dock is a simulation.

The local command accepts a strict `scenographist.offline-rehearsal/1` plan with a take ID, take digest, a 48 kHz score v2, allowed source IDs, optional branch choices and cue-linked captions. Open a new journal with the first command. It contains the normalized plan digest and an empty list of entries. Each recorded entry has a unique ID, a strictly increasing sequence, an integer wall sample and a typed command. Replay the journal through an explicit wall sample with the second command.

```sh
node --import tsx script/rehearse-offline.ts plan.json --new > journal.json
node --import tsx script/rehearse-offline.ts plan.json journal.json 480000 > rehearsal-receipt.json
```

The journal records explicit authority selection and loss. A restored source does not resume playback automatically. Each branch-specific cue belongs to one branch, and selecting another branch changes future triggers. Seeking reconstructs state without emitting cue captions. Lost acknowledgement stays unknown. A cue's project sample, wall sample and acknowledgement are recorded separately. The display entry compares a supplied frame ID and sample to the pinned frame rate. The CLI has no equipment, network or account permissions.

## Qualification

- The 12-second fixture holds at one second through a seven-second interruption. Cues due at two, four and six seconds do not catch up together. The mounted Chromium dock was tested by injecting page visibility and driving the browser clock, with the first cue alone firing after keyboard Resume.
- Twenty seeded restart points in a ten-minute simulation each reconstruct the same independently enumerated 120 occurrences. Input replay covers a second source, source loss, explicit recovery, a changed branch, conflicting input, a missing acknowledgement and a +4,000-sample display observation. The CLI generated identical receipt bytes twice from a separate local fixture.
- Native Studio saves remain score v1. The offline score v2 is explicit and no previous take is rewritten. Motion curves for equipment simulation, combined live take authority and venue-device timing remain unverified.
