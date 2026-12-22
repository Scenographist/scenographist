# Queue-pause prototype

This development-only prototype uses the queue-pause review exercise. The queue, operator names, policy revisions and operation receipts are synthetic. The browser keeps the reason and mock receipt in tab storage. [Remediation scope](https://github.com/Scenographist/scenographist/issues/130) · [Review exercise](https://github.com/Scenographist/scenographist/issues/580)

## Review states

Start the Vite development server with `npm exec vite`. The links use its default port, 5173. **More** switches between the same fixtures in the prototype.

| State | What to review |
| --- | --- |
| [Authorized review](http://localhost:5173/dev/queue-pause?case=review) | Preview renders is the only queue in scope. Review the affected jobs, expiry and recovery path, type a reason and confirm the scope. Cancel keeps the reason and clears confirmation. |
| [Read-only receipt](http://localhost:5173/dev/queue-pause?case=read-only) | The permission status and the existing audit receipt are visible. The review form is reserved for an operator with the simulated `operate` capability. |
| [Stale approval](http://localhost:5173/dev/queue-pause?case=stale) | The draft reason remains editable. The expired revision blocks submission and the message asks for a fresh approval. |
| [Newer pause](http://localhost:5173/dev/queue-pause?case=conflict) | Revision 20 supersedes the proposal. **View operation receipt** opens the saved reference for the newer pause. |
| [Uncertain completion](http://localhost:5173/dev/queue-pause?case=uncertain) | Confirm and simulate once. The outcome directs the operator to the existing receipt. Reloading opens the same outcome and reference. Expiry still requires a separate resume decision. |

## Linked artboards

- [Authorized review, desktop, 1440 × 900](evidence/queue-pause-prototype/desktop-review.png)
- [Authorized review, phone, 390 × 844](evidence/queue-pause-prototype/phone-review.png)
- [Uncertain receipt, phone, 390 × 844](evidence/queue-pause-prototype/phone-receipt.png)

Focus proceeds from Commands and More to Reason, the confirmation checkbox, Cancel and Simulate pause. Cancel moves focus to its status. **Return to draft** focuses Reason. **View operation receipt** focuses the receipt heading. `M` opens the scenario disclosure and `R` opens an available receipt. Use Tab and Enter or tap the same controls. Scenario selection sits behind More, outside the review form.

`tests/e2e/queue-pause-prototype.spec.ts` covers the two viewports, keyboard and touch controls, the axe scan, blocked actions, cancelled review, reload and the receipt. It also records requests to confirm that the prototype sends no mutation. The design exercise leaves real remediation subject to the owner’s action-list and separate-grant decisions in #130.
