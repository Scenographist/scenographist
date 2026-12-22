# Raw GPU provider review template

Use one private record per offer. For each row record the answer, primary source or written provider response, retrieval date and whether an unknown blocks approval. Start each unanswered row at **Unknown — needs account or written answer**. The reviewer retrieves official pages. If the reviewing session cannot access a page, the owner retrieves it and the row stays unknown until then.

| Criterion | Answer | Primary source | Retrieval date | Blocks approval if unknown |
| --- | --- | --- | --- | --- |
| Root on plain VM or bare metal | | | | Yes |
| Single-tenant or shared host, isolation guarantees | | | | Yes |
| Contracting provider, physical host operator and region | | | | Yes |
| Published attestations and scoped services | | | | Owner decides |
| Volume and snapshot deletion at termination and evidence of deletion | | | | Yes |
| Control API token scoping | | | | Yes |
| API teardown for instances, disks, IPs and retained resources | | | | Yes |
| Guest agent permissions and whether it can be removed | | | | Yes if agent access is unresolved |
| Billing unit and reporting delay | | | | Yes for a rental |
| Outbound transfer charges | | | | Yes for a rental |
| Quota lead time | | | | Owner decides |
| Prepaid ceiling or create-time provider auto-termination | | | | Yes, subject to the one-shot sweep below |
| GPU class and applicable driver licence terms | | | | Yes |
| Driver publisher, provenance and version | | | | Yes |
| Headless Vulkan support and validation method | | | | Yes for a Vulkan workload |
| Custom image import or repeatable user-data bootstrap | | | | Yes |
| Boot image ID, operating system and installed components | | | | Yes |
| Exact raw-compute control API hostnames and paths, and how they are separated from managed inference | | | | Yes |

A managed inference endpoint or hosted model service is ineligible. The raw-compute control API must have a bounded host and path policy. If the offer lacks a prepaid ceiling or create-time provider auto-termination, approval requires an independently scheduled one-shot control-plane sweep. Verify that the sweep lists by the run's unique tag, terminates every tagged resource at the deadline, and verifies teardown. A budget alert alone does not bound spend.

## Private subprocessor and execution-location record

| Field | Owner entry |
| --- | --- |
| Contracting legal entity and any separate physical host operator | |
| Processing location, country and region | |
| Purpose, customer data categories, derived data and logs | |
| Provider staff and guest-agent access, including support snapshots | |
| Deletion at termination and evidence the provider supplies | |
| Retention periods for volumes, snapshots and logs | |
| Further subprocessors, source and retrieval date | |
| Applicable transfer mechanism and owner approval | |
| Effective date, customer notice and publication approval | |

## Proposed #415 pre-spend amendment

Before any rental, complete the private raw GPU criteria and execution-location records. Every required criterion must have primary evidence or a documented owner disposition. Verify create-time expiry and list-and-delete teardown. For an offer without a provider-side prepaid or create-time termination bound, rehearse the independent one-shot tag sweep before customer data or rental authorization. Record D2b for the specific rental. Keep any managed inference credentials and endpoints outside the control-plane policy.

## Owner account checklist

- [ ] Owner approves the account and eligible data categories under D2a.
- [ ] Owner opens one isolated account and verifies the provider-side limit or prepaid balance without authorizing spend.
- [ ] Owner requests only the planned GPU quota.
- [ ] Owner records D3 eligibility and confirms that no instance was created.

Keep filled records, account identifiers and pricing in the private review record. Publication of a subprocessor entry requires the owner's approval.

[Provider criteria work order](https://github.com/Scenographist/scenographist/issues/443) · [GPU pilot](https://github.com/Scenographist/scenographist/issues/415)
