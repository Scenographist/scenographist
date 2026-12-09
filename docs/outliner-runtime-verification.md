# Outliner accessible-name verification (#139)

The original hierarchy.test.tsx accessible-name assertion remains unchanged.
The audit's exact runtime versions were not recorded in the issue, so this
comparison does not identify or claim to recreate that original environment.

## Baselines

| Environment | Original hierarchy tests | Full client suite |
| --- | --- | --- |
| Clean main dcd087e, macOS arm64, Node 22.23.4 | 11 passed | 434 passed |
| Same checkout, shuffled order, seed 139 | 11 passed | Not rerun |
| Same checkout, Turkish locale | 11 passed | Not rerun |
| Same checkout, host Node 26.8.1 | 11 passed | Not rerun |
| Main push CI 48167823676, Ubuntu runner, Node 22.23.5 / npm 10.9.9 | 11 passed | 434 passed |
| PR #184 f298422, local Node 22.23.4 | 12 passed | 435 passed |

Local lockfile versions: React 18.3.1, Testing Library 16.3.3, Vitest 4.1.12,
JSDOM 31.0.1, axe-core 4.14.1, Vite 7.3.8 and Playwright 1.65.2.
The clean-main test and outliner file blobs also match the two recorded audit
revisions 4489feb and eb0a8c5.

## Independent browser evidence

A calibration button with visible words and a matching name produces zero
violations in Chromium 159.0.8154.6. Giving that button an unrelated name produces
one label-content-name-mismatch violation; neither result is incomplete.

In JSDOM, both calibration cases are **incomplete**, with zero passes and zero
violations. Its missing canvas implementation is reported by axe. Therefore a
zero-violation unit assertion alone cannot establish browser compliance. This
observation does not explain the undocumented original audit failure.

Actual Studio on clean main and PR #184 independently reproduces three browser
violations: Bar counter · generating 40%, Table · failed, and
Lamp · candidates ready. The label and status spans have a visual flex gap but
no DOM word separator. The browser checks the concatenated words. PR #184 also
correctly fixes the independently reproduced part-label mismatch
(part-1 versus the visible Front leg); that work is reused here.

An explicit whitespace text node separates the object and state words. The new
unit regression checks the raw combined text, while outliner-labels.spec.ts
calibrates the browser rule and checks the real Studio tree with all three
original axe rules. Fixture job metadata is intercepted; no provider operation
is started. The original assertion and axe rules are retained.

The fixed browser passes all three status labels and the reused part label.
All 436 client tests and four TypeScript targets pass locally. Exact-head CI is
reported in the pull request. Physical VoiceOver/TalkBack and device retests
remain tracked in #147 / #156; Chromium automation is not spoken-AT evidence.
