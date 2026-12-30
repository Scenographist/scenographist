# Provider register

> **Historical notice (22 December 2026, #440).** This register records the earlier
> direction for Meshy, Tripo, Rodin, World Labs, SAM 3D on a serverless endpoint,
> Hunyuan3D-Part, Workers AI and Zoo. Decision D1 in the register of #439 rules out hosted
> model, CAD and generation services. Do not accept terms, buy credits or set keys on the
> strength of a row here. The rows stay because current code still reads this register
> until #372 and #453 replace it, and because saved assets keep their provenance. Spark is
> a browser library and is not affected.

This register records, for every third-party model, API or library the Worker
depends on, what we use it for, what its terms say about delivering, storing and
re-serving the output to paying subscribers, and what it costs.

Rules:

- **No provider adapter is merged into the Worker until its id has a row here
  with status `confirmed`.**
- Statuses are `confirmed` | `unconfirmed` | `blocked`.
  - `confirmed`: delivery to our users with commercial use by them, and storage
    in our R2 with re-serving, are both answered "yes" at the primary source,
    and the unit price is known where a price applies.
  - `blocked`: the primary source forbids the product's use.
  - `unconfirmed`: anything else, including "the primary source could not be
    read".
- Generated output is never described as "exact". It is **visual only**.
- The reading below was done by an engineer-assistant, not by legal review.
  "Confirmed" means confirmed at the primary source on the date read, nothing
  more.

How the 2026-12-04 reading was done: the session's network allowed only package
registries (npm, PyPI) and `raw.githubusercontent.com`. The provider websites
(`meshy.ai`, `docs.meshy.ai`, `tripo3d.ai`, `hyper3d.ai`, `worldlabs.ai`,
`docs.worldlabs.ai`, `zoo.dev`, `developers.cloudflare.com`, `huggingface.co`)
**could not be fetched**. So:

- "Verbatim" quotes come from files actually downloaded and read: GitHub
  licence files, the providers' own SDK and OpenAPI files, and the Cloudflare
  docs source on GitHub.
- Quotes marked *search excerpt* come from a web-search index snippet of the
  provider's own page. They are **not verified verbatim** and are not enough to
  confirm a row. Every row that rests on them stays `unconfirmed` until someone
  reads the page directly.

## Meshy

Primary sources read 2026-12-08 (no longer inaccessible):
[terms, updated December 4](https://www.meshy.ai/terms-of-use),
[enterprise](https://www.meshy.ai/enterprise),
[API pricing](https://docs.meshy.ai/en/api/pricing).

| Field | Verified fact / remaining decision |
| --- | --- |
| Scope | Meshy object generation, including the legacy modes labelled 3D and CAD; output remains visual only, not parametric CAD |
| Output | Terms §4 paid customers own output where law permits; free output is CC BY 4.0. §2.4 requires evaluation and preservation of AI identifiers. Ownership does not itself establish permission to resell the service |
| Storage | §2.5 deletes non-Enterprise API outputs after three days; back up legitimate output promptly. Enterprise retention follows its agreement/configuration |
| Customer-facing product | §2.6(v) prohibits “resell or redistribute the Service or access to the Service”. Enterprise advertises white-label generation inside a product. Scenographist's applicable agreement/permission remains unconfirmed; do not infer it from asset ownership |
| Price | Pro+ API access; model/texture configuration determines provider credits. Meshy-7.5/7.1/6 mesh-only20, 2K/4K30, 8K35 credits; these are provider units, not a verified per-product dollar margin. Meshy-7 generation retires2026-12-31 |
| Status | Unconfirmed pending owner agreement/entitlement for this product. Existing shipped-provider exception is unchanged; this audit grants no new permission and made no paid calls |

## Tripo

| Field | Value |
|---|---|
| Use in product | Second mesh provider candidate. Issue #9 |
| Primary sources | [Terms](https://www.tripo3d.ai/terms), [API pricing](https://developers.tripo3d.ai/en/pricing), [API billing](https://developers.tripo3d.ai/en/docs/billing), now retrievable. SDK paths below retain the existing implementation |
| Date read | Owner confirmation 2026-12-04; public terms/pricing rechecked 2026-12-09 |
| Plan / tier | API (pay-as-you-go credits) |
| Deliver to users, commercial use | Current §5.2.2 permits commercial exploitation and redistribution of Paid Content, including paid entitlements, subject to the agreement and third-party rights. §5.2 also covers automated workflows. Verify applicability to the owner's API account/order form; the existing owner confirmation is preserved, not renewed or accepted on their behalf |
| Store in R2 and serve again | Paid Content rights include copying/distribution under the applicable agreement. Owner must confirm input rights and API account/data policy; free outputs must not be assumed private |
| Attribution | Current §3.2 requires retaining AI identifiers; §5.2.1 does not add a free-output attribution requirement. Follow the applicable agreement rather than the old search excerpt |
| Price | Official H3.1 text-to-3D $0.10 untextured / $0.20 standard texture; image-to-3D $0.20 / $0.30. Basic segmentation $0.40. Billing retains 1 provider credit = $0.01. H3.5 is separately priced preview functionality; the existing adapter is not upgraded by this documentation |
| API shape | See "Second mesh provider: Tripo API v3" below |
| Status | **confirmed** by the product owner on 2026-12-04: commercial use of output for subscribers is allowed. The terms were not read at source from the build container; keep the owner's confirmation on file |

### Second mesh provider: Tripo API v3 (from the official SDK source, verbatim paths)

- Base URL `https://openapi.tripo3d.ai` (global) or `https://openapi.tripo3d.com` (CN). The SDK README says the v2 API "is shut down on 2026-10-31", so use v3 only.
- Auth: `Authorization: Bearer <api_key>`.
- Response envelope: `{code, data, message, suggestion, request_id}`. `code != 0` is an error. The payload is in `data`.
- Create a task (all `POST`; each returns `data.task_id`):
  - `/v3/generation/text-to-model` with body `{prompt, model: "v3.1-20260211", negative_prompt?, texture?, pbr?, face_limit?, texture_quality?, geometry_quality?, quad?, generate_parts?, smart_low_poly?, export_uv?, compress?: "geometry"}`
  - `/v3/generation/image-to-model` with body `{input, model, ...}`. `input` is an image URL, a `file_token`, or a previous image task id.
  - `/v3/generation/multiview-to-model` with body `{inputs: [front,left,back,right], ...}`.
- Upload: `POST /v3/files` (multipart, up to 50 MB) returns `file_token`. For larger files, `POST /v3/files/presign {format}` returns `{upload_url, file_token}` and you PUT to it. The API caps uploads at 150 MB.
- Poll: `GET /v3/tasks/{task_id}` or `POST /v3/tasks/list {task_ids}`. Status is one of `queued | running | success | failed | cancelled | banned | expired`. Other fields: `progress`, `running_left_time`, `queuing_num`, `error_code`, `error_msg`, `credits_consumed`.
- Output (`data.output`): a single signed `model_url` (GLB by default; SDK aliases are `model` and `pbr_model`), plus `rendered_image_url`, `generated_image_url`, `uv_render_url`, `rendered_video_url`. URLs are signed CDN links fetched **without** the API key. Copy them to R2 promptly.
- Convert format: `POST /v3/models/convert {input: task_id, format, ...}`.
- Account: `GET /v3/account/balance` and `GET /v3/account/usage`.

### Part segmentation on Tripo (#32, primary docs checked2026-12-08)

- [Segmentation contract](https://developers.tripo3d.ai/en/docs/mesh-segment):
  `POST /v3/mesh/segment`, model`v2.0-20260430`, accepts a task ID, file token
  or URL. Simple/balanced/detailed granularity; connectivity splitting defaults
  true. Optional reference images override those controls and are not wired here.
  The provider advertises150MB; Scenographist retains its conservative50MiB
  multipart input/100MiB output limits.
- [Task metadata](https://developers.tripo3d.ai/en/docs/task-query) advertises
  at least seven full days of retention; `files_expire_at` is authoritative when
  available. Current local history lacks that deadline, so the task-ID shortcut
  conservatively requires parseable, nonfuture creation within seven days plus
  completion freshness. A recent local finish cannot extend an old task's
  eligibility. Other source tasks are reimported from owned R2 bytes.
  Eligibility is rechecked at dispatch/manual retry, not only at initial enqueue;
  the owned backup must pass size and geometry validation before upload.
  Upload→import remains supported; the newer direct-file-token
  path is optional, not a reason to duplicate the existing adapter.
- [Global API pricing](https://developers.tripo3d.ai/en/pricing) lists basic
  Segmentation at**$0.40 per task**, distinct from Smart Segmentation and part
  completion. [Billing](https://developers.tripo3d.ai/en/docs/billing) defines
  1providercredit=$0.01; task results retain`credits_consumed` and add
  `cost_amount`/`currency`. Successful split accounting is saved alongside the
  GLB; it never overwrites Scenographist's product quote.
- Provider price is now verified. The production product-price row remains
  absent pending the owner's decision on a20productcredit($0.40) offer; no
  latency estimate or paid acceptance result is invented. The API exposes
  provider cost separately. No paid test was run and no credential provisioned.
- Hunyuan stays ineligible. Deterministic partition by existing mesh nodes is
  available locally in the renderer, preserving transforms/materials. Connected
  topology components could be a later local fallback, but do not provide
  semantic labels or separate touching/welded parts like an AI segmentation
  service. No unverified checkpoint/provider is introduced.

## Rodin

| Field | Value |
|---|---|
| Use in product | Second mesh provider candidate. Issue #9 |
| Primary sources | https://hyper3d.ai/legal/terms, https://hyper3d.ai/legal/copyright-license, https://hyper3d.ai/help/articles/how-many-credits-does-each-hyper3d-generation-cost (**not fetchable**) |
| Date read | 2026-12-04 (search index only) |
| Plan / tier | Business plan (*search excerpt*: $120/month with "full API access"; no API on Free or Creator) |
| Deliver to users, commercial use | **Unanswered.** *Search excerpt*: terms let users export "for commercial use", with scope depending on plan. The Copyright License reportedly grants a licence, not title, and bars using content to "build a competing service". That clause needs reading, because our product is itself a 3D generation service |
| Store in R2 and serve again | Unanswered |
| Attribution | Unknown |
| Price | *Search excerpt*: Gen-2.5 base 0.5 credit (other page: "from 1 credit"); credits $1.50 each. Not reconciled, not confirmed |
| Status | **unconfirmed** (the "competing service" clause could make it `blocked`; read it first) |

## World Labs World API

| Field | Value |
|---|---|
| Use in product | Environments (Gaussian-splat worlds, collider meshes). Issue #12 |
| Primary sources | [Pricing](https://docs.worldlabs.ai/api/pricing), [terms](https://docs.worldlabs.ai/terms-of-service), [generation](https://docs.worldlabs.ai/api/reference/worlds/generate), [operations](https://docs.worldlabs.ai/api/reference/operations/get), [retirement](https://docs.worldlabs.ai/discontinuation) |
| Date read | 2026-12-08; primary pages now accessible |
| Plan / tier | Existing World API accounts; credit purchases/autorefill end2026-12-08 |
| Commercial use | Terms§3.3(b,d) permit paid/API commercial output use and downstream licensing, subject to API restrictions, attribution, order forms and service terms. Free-account outputs retain noncommercial restrictions. This source verification does not accept terms for the owner |
| R2 storage | API§2.10 requires observing documented/order-form retention restrictions; verify the owner's applicable agreement. Download legitimate assets before provider CDN retirement; no perpetual hosting entitlement is inferred |
| Attribution | Follow applicable API attribution requirements and order form |
| Provider billing | $1/1250providercredits. Text/non-pano: Draft230($0.184), Standard1580($1.264). Pano:150/1500($0.12/$1.20). Multi-image/video:250/1600. Plus world generation is dynamic1500–3000 before any pano charge (text total1580–3080); it is not the selected Standard model. Settled operation.cost.total_credits is recorded separately from product quotes |
| Product quote | Existing13Draft/124Final Scenographist credits remain unchanged. These are product prices, not exact provider charges. Owner pricing policy is separate |
| Status | Existing owner confirmation2026-12-04 preserved; no paid jobs run during this audit. Marble/World API ends2027-01-08; CDN assets remain only through2027-02-28. Atlas is a separate product/account/key/API, requiring an owner migration decision |

### Retirement inventory (#1111)

Before the asset links end on 2027-02-28, list which worlds have their files in
our own storage and which still point at the provider. The inventory is
read-only and offline: it reads two database exports and prints counts and
lists, with each world's owner. It fetches nothing and changes nothing.

```
node --import tsx scripts/deployment/world-asset-inventory.ts --sql
node --import tsx scripts/deployment/world-asset-inventory.ts --scenes scenes.json --jobs jobs.json [--json]
```

Only a link counts as "at the provider". A reference that is neither a link
nor a key in the owner's own folder is counted apart as "not recognised", to
check by hand, and is not in the number that needs a copy. Ids and field names
that are not plain are printed in quotes with control characters written out.

`--sql` prints the two SELECTs to export. The exports hold user ids and scene
contents; keep them out of the repository. The inventory does not check that a
stored key still has its file (the recovery report does), and it copies nothing.
The checked copy, its dry run and what happens after the date are in
[world-copies.md](world-copies.md); it needs the owner's approval on #1111.

### World API reference (primary docs rechecked2026-12-08)

- Base URL `https://api.worldlabs.ai`. Auth header `WLT-Api-Key: <key>`.
- `POST /marble/v1/worlds:generate` with body `{world_prompt, model?, display_name?, seed?, tags?, permission?}`.
  - `model` is one of `marble-1.0-draft | marble-1.0 | marble-1.1 | marble-1.1-plus` (legacy names are deprecated).
  - `world_prompt.type` is one of:
    - `text`: `{text_prompt, disable_recaption?}`
    - `image`: `{image_prompt, text_prompt?, is_pano?: "auto"|true|false, disable_recaption?}`. A **panorama** is sent as an `image` with `is_pano`.
    - `multi-image`: `{multi_image_prompt: [{azimuth?, content}], reconstruct_images?}` (up to 4 images, or 8 in reconstruct mode). This is the closest thing to "layout"; there is **no separate layout prompt type**.
    - `video`: `{video_prompt}`.
  - Media is given as one of:
    - `{source:"uri", uri}` (public URL)
    - `{source:"data_base64", data_base64, extension}` (bytes)
    - `{source:"media_asset", media_asset_id}`, after `POST /marble/v1/media-assets:prepare_upload {file_name, kind:"image"|"video", extension}` returns `{media_asset, upload_info}`.
  - The schema comment says inline data up to 10 MB and URL references up to 20 MB.
- Response: an operation `{operation_id, done, error?, metadata (progress), response?, cost?: {total_credits, line_items}, created_at, expires_at}`.
- Poll with `GET /marble/v1/operations/{operation_id}` until `done=true`. `response` is then the World. Fetch it again later with `GET /marble/v1/worlds/{world_id}`.
- World: `{world_id, display_name, model, world_marble_url, assets}`. Assets:
  - `assets.splats.spz_urls` is a map keyed by resolution (100k / 500k / full). **Format is SPZ.**
  - `assets.splats.semantics_metadata` is `{metric_scale_factor, ground_plane_offset}`.
  - `assets.mesh.collider_mesh_url` is the collider mesh (GLB per docs search excerpt).
  - `assets.mesh.hq_mesh_url` is the high-quality textured mesh, present only after export.
  - `assets.mesh.full_res_mesh_url` is the vertex-coloured mesh.
  - Also `assets.imagery.pano_url`, `assets.thumbnail_url` and `assets.caption`.
- Export: `POST /marble/v1/worlds/{world_id}:export {asset_type: "splats"|"mesh", format: "ply"|"glb", resolution?: full_res|500k|150k|100k, mesh_variant?: textured|vertex_colored}` returns an operation with result `{url, format, ...}`. PLY splat export is synchronous; HQ mesh export is asynchronous (docs search excerpt).
- Other endpoints: `GET /marble/v1/credits`, `POST /marble/v1/worlds:list`, `POST /marble/v1/pano:depth_to_rgb`.
- Draft/final mapping: draft = `marble-1.0-draft` (150 credits); final = `marble-1.1` (1,500) or `marble-1.1-plus` (variable).

## SAM 3D Objects

| Field | Value |
|---|---|
| Use in product | Image to blockout. Issue #22 (self-hosted weights; GPU host rows are out of scope here) |
| Primary sources | https://github.com/facebookresearch/sam-3d-objects/blob/main/LICENSE and README (read verbatim via raw.githubusercontent.com) |
| Date read | 2026-12-04 |
| Licence | "SAM License", Last Updated November 19, 2025. README: "The SAM 3D Objects model checkpoints and code are licensed under [SAM License](./LICENSE)." |
| Commercial use / deliver to users | **Commercial use is permitted subject to SAM License conditions, including trade-control and prohibited-end-use restrictions.** §1.a: "a non-exclusive, worldwide, non-transferable and royalty-free limited license ... to use, reproduce, distribute, copy, create derivative works of, and make modifications to the SAM Materials". Patent grant: "to make, have made, use, offer to sell, sell, import". Limits are trade controls and ITAR, and §1.b.v bars "military or warfare purposes, nuclear ... espionage ... guns or illegal weapons" |
| Store and serve output again | **Yes (not restricted).** The licence places no restriction on outputs; §3 only disclaims warranty on "ANY OUTPUT AND RESULTS" |
| Attribution / notices | If we distribute the materials (weights or code), "provide a copy of this Agreement". Research publications must acknowledge. No output attribution |
| Price | n/a (open weights; hosting cost tracked elsewhere) |
| Status | **confirmed** (licence and commercial use answered at source). Caveat: no reverse-engineering clause (§1.b.iv) and indemnity (§5.b) |

### SAM 3D Objects as provider `sam3d` (#31)

- **Register row:** `unconfirmed` (2026-12-07). The model licence above was read at source. The hosting choice and the gated checkpoint download still need the owner's sign-off, so `assertProvider` refuses the provider until it is confirmed.
- **Secrets:** `SAM3D_ENDPOINT`, `SAM3D_API_KEY`, plus the `PUBLIC_ORIGIN` variable.
- **Runtime needs** (from the repository README): a GPU with at least 32 GB, Linux, CUDA 12.1, torch 2.5.1. Masks come from SAM 3 (also SAM License, gated checkpoints).

### GPU host and cost verification (#31)

RunPod's queue API is implemented; no endpoint has been provisioned by this
work. The earlier search-excerpt dollar figures and speculative per-photo
price have been removed. There is no approved SAM 3D credit row. The owner
must supply a current rate for the selected GPU/region and measured timings
to `gpu/sam3d/cost.py`, then review storage, idle/active policy and retries.
See the [RunPod runbook](../gpu/sam3d/README.md) and
[pinned inference/licence sources](../gpu/sam3d/SOURCES.md).

SAM 3 and SAM 3D have separate environments because their dependency pins
conflict. Both checkpoint repositories report a manual gate; reading the
public SAM licences does not establish owner access approval. The register
remains unconfirmed, and actual GPU build/inference is still outstanding.

## Hunyuan3D-Part

| Field | Value |
|---|---|
| Use in product | Part segmentation (P3-SAM) and part completion (X-Part). Issue #23 (self-hosted) |
| Primary sources | https://github.com/Tencent-Hunyuan/Hunyuan3D-Part/blob/main/LICENSE and README (read verbatim). Weights: https://huggingface.co/tencent/Hunyuan3D-Part (not fetchable) |
| Date read | 2026-12-04 |
| Licence | "TENCENT HUNYUAN 3D-PART COMMUNITY LICENSE AGREEMENT", release date September 23, 2025 (custom; covers both P3-SAM and X-Part) |
| Commercial use | Yes within Territory, under 1M MAU: §4 "greater than 1 million monthly active users ... You must request a license from Tencent". Also "Tencent claims no rights in Outputs You generate" (§6.d) |
| Territory | **Excludes EU, UK, South Korea.** "THIS LICENSE AGREEMENT DOES NOT APPLY IN THE EUROPEAN UNION, UNITED KINGDOM AND SOUTH KOREA". §5.c: "You must not use, reproduce, modify, distribute, or display the Tencent Hunyuan 3D-Part Works, Output or results ... outside the Territory." |
| Deliver to users / store and serve | Only to users inside the Territory. Serving output to EU/UK/KR subscribers is unlicensed |
| Attribution / notices | §3.a: give recipients "of ... products or services using them a copy of this Agreement". §3.e: disclose the provider's legal name and "state that Tencent is not affiliated". AUP item 12: machine-generated content placed in public must be identified as such. §5.a: we must put the §5(a)/(b) use restrictions in our own terms. "Powered by Tencent Hunyuan" is encouraged (§3.c) |
| Price | n/a (open weights) |
| Status | **blocked**. The licence forbids using or displaying output in the EU, UK and South Korea, and the product serves subscribers globally from Cloudflare's edge. Revisit only if the product geo-restricts this feature |

### Segmentation alternatives (#32, read 2026-12-07)

| Candidate | Licence (read at the repository's licence file) | Usable? |
|---|---|---|
| **Tripo `/v3/mesh/segment`** | Tripo terms (owner-confirmed row above) | **Chosen.** Basic provider charge verified at $0.40/task; product quote and real-task validation still gated (see Tripo) |
| PartField (NVIDIA) | NVIDIA licence, non-commercial | No |
| PartPacker (NVIDIA) | NVIDIA licence, non-commercial | No |
| SAMesh | No licence file | No (no grant) |
| GeoSAM2 | Apache-2.0 code; weight licence not verified | Maybe later, self-hosted. Needs a GPU host (see #31) |
| SAMPart3D | MIT code; weight licence not verified | Maybe later, self-hosted. Needs a GPU host |
| Meshy Auto Split | Not verified; works only on Meshy 6/7 models | No (cannot split arbitrary GLBs) |

## Workers AI vision model (Mistral Small 3.1)

| Field | Value |
|---|---|
| Use in product | Up to six owned PNG/JPEG/WebP references with the brief; 5 MiB each / 15 MiB total. Register id `workersai-vision` |
| Primary sources | [Official model card](https://huggingface.co/mistralai/Mistral-Small-3.1-24B-Instruct-2503), [Mistral release](https://mistral.ai/news/mistral-small-3-1/), [Apache2.0](https://www.apache.org/licenses/LICENSE-2.0), [Cloudflare model page](https://developers.cloudflare.com/workers-ai/models/mistral-small-3.1-24b-instruct/), [official request schema](https://github.com/cloudflare/cloudflare-docs/blob/production/src/content/workers-ai-models/mistral-small-3.1-24b-instruct.json), [Workers AI service terms](https://www.cloudflare.com/service-specific-terms-developer-platform/). Read on2026-12-08 |
| Licence / commercial use | Model card and Mistral release identify Apache2.0; the model card explicitly permits commercial use. Retain required licence/notices when redistributing model code/weights; no trademark grant or warranty. No gated terms accepted here |
| Service / output | Cloudflare treats inputs/outputs as Customer Content and retains customer rights; model terms, input rights, end-user support and third-party Gateway terms still apply. Reading terms is not an account permission or live-provider check |
| Request | Existing `@cf/mistralai/mistral-small-3.1-24b-instruct`, `guided_json`, messages containing inline image data URIs; remote image URLs not accepted. 128,000-token documented context |
| Price | Published rates $0.351/M input tokens and $0.555/M output tokens. Existing product quote stays2credits ($0.04); actual billed usage has not been measured and is not guaranteed below the quote |
| Status | Register remains **unconfirmed**; licence verified at source, but no account permission, live vision execution or provider performance claimed. Reference images remain stored-only until the existing gate is cleared. See `docs/breakdown-evaluation.md` for exact remaining preview checks |

## Spark

| Field | Value |
|---|---|
| Use in product | Gaussian-splat renderer in the browser (World API environments). Issue #12 |
| Primary sources | https://github.com/sparkjsdev/spark/blob/main/LICENSE and README (verbatim); npm registry `@sparkjsdev/spark` (metadata and 2.4.0 tarball type definitions) |
| Date read | 2026-12-04 |
| Licence | **MIT**: "The MIT License / Copyright © 2025 WORLD LABS TECHNOLOGIES, INC." |
| Commercial use / ship to users | Yes. MIT: "without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell" |
| Store and serve again | n/a (library; we bundle it). Keep the MIT notice in the bundle |
| Attribution | Include the MIT copyright and permission notice |
| Version | 2.x exists. npm `@sparkjsdev/spark`, **latest 2.4.0** (published 2026-10-20). Earlier releases: 0.1.x, then 2.0.0 to 2.3.1 |
| Formats | README: ".PLY (also compressed), .SPZ, .SPLAT, .KSPLAT, .SOG". The `SplatFileType` enum is `ply, spz, splat, ksplat, pcsogs, pcsogszip, rad` |
| Controls | Tint: `SplatMesh.recolor` (THREE.Color) and `opacity`. Clipping and region edits: `SplatEdit` with SDF shapes (`plane, sphere, box, ellipsoid, cylinder, capsule, ...`) and RGBA blend modes (`multiply, set_rgb, add_rgba`). Also `SparkRenderer.clipXY` (frustum clip), `falloff`, and object/world modifiers (shader graph "dyno"). **No dedicated exposure property found**; do exposure through `recolor` / multiply edits or three.js tone mapping |
| LOD / streaming | Built in: `lod`, `lodScale`, `enableLod`, `lodSplatCount` / `lodSplatScale` on SparkRenderer. Paged loading through `paged` / `PagedSplats` (`rootUrl`, `requestHeader`). `SplatMesh` accepts `url`, `fileBytes` or a `stream` + `streamLength`. World API SPZ at 100k/500k gives a cheap first LOD |
| Price | Free |
| Status | **confirmed** |

## Zoo text-to-CAD

Rechecked 2026-12-08 at primary sources. **Disabled**: no owner-approved SaaS
permission, verified account rate/quote or credentials. No live requests.

| Contract | Verified fact and remaining decision |
| --- | --- |
| Terms | [April 15 terms](https://zoo.dev/terms-and-conditions) §3 restricts service use to internal business purposes and limits resale/third-party use. §7(a) assigns input/output ownership subject to §7(b), whose service/improvement/training licence and plan-dependent opt-out require an owner data-policy decision. Output ownership alone does not establish permission to embed the service in this customer-facing product; obtain a suitable order form/confirmation. No terms accepted here. |
| Pricing | [API pricing](https://zoo.dev/api-pricing) describes usage-based successful billable operations/sessions, with plan-dependent allowances. [Billing list](https://zoo.dev/docs/developer-tools/api/billing) and the current spec mark both copilot and modeling WebSockets billable. The old search excerpt `$0.0083/s` remains unverified; no fixed product quote or paid execution is enabled. |
| API | [Official OpenAPI](https://raw.githubusercontent.com/KittyCAD/kittycad.ts/main/spec.json) still has no REST text-to-CAD create route. `GET /ws/ml/copilot` returns KCL; heartbeat/reconnect/conversation handling and subsequent engine execution/export are separate operations. REST file conversion does not execute KCL. Current `POST /execution/jobs` is a feature-gated generic argv/runtime/compute job contract, not a text-to-CAD creation endpoint or proof that a KCL runtime is available to this account. |
| Alternative | [Restricted custom CAD](custom-cad.md) produces bounded parametric rectangular geometry and STEP without a template or provider. It does not implement unrestricted natural-language modeling or certify fabrication readiness. |

Keep Zoo gated until the owner selects the architecture, confirms downstream
product use and data terms, supplies credentials and establishes a rate plus a
bounded preflight quote for the complete copilot/engine workflow.

The [9 December decision table](provider-decisions-2026-12-09.md) records a
pricing retrieval discrepancy: one scrape displayed `$0.0083/s`, but a fresh
direct HTTP response and another reading displayed no numeric rate. Do not
promote that value to a verified account quote. It also distinguishes the
documented CLI KCL-to-STEP path from an unverified engine command payload.

## Workers AI models

| Field | Value |
|---|---|
| Use in product | `@cf/meta/llama-3.1-8b-instruct` (text) and `@cf/black-forest-labs/flux-1-schnell` (images). Shipped today |
| Primary sources | Cloudflare docs source on GitHub: `cloudflare-docs/src/content/docs/workers-ai/platform/pricing.mdx`, `src/content/workers-ai-models/flux-1-schnell.json`. Llama licence: github.com/meta-llama/llama-models `models/llama3_1/LICENSE`. FLUX: github.com/black-forest-labs/flux `model_licenses/LICENSE-FLUX1-schnell` (Apache 2.0). All read verbatim. Cloudflare Service-Specific Terms and https://bfl.ai/legal/terms-of-service were **not fetchable** |
| Date read | 2026-12-04 |
| Plan / tier | Workers Paid |
| Llama 3.1 8B: commercial use, deliver | Yes. Licence grants use and distribution. §2 only bites above "700 million monthly active users" |
| Llama: attribution | §1.b.i: a product "that contains any of them" must "prominently display “Built with Llama”" and include the licence. Whether a hosted-API consumer must do this is a reading question; showing "Built with Llama" on an about page is cheap and safe |
| FLUX.1 schnell | Weights Apache 2.0 (verbatim header "Apache License Version 2.0"). The Cloudflare model catalogue lists `"terms": "https://bfl.ai/legal/terms-of-service"` for this model, and that page was not read |
| Store and serve output again | Not restricted by either model licence. Cloudflare's own Workers AI terms not read |
| Price | `$0.011 per 1,000 Neurons`, 10,000 Neurons/day free. llama-3.1-8b-instruct: "$0.282 per M input tokens / $0.827 per M output tokens". flux-1-schnell: "$0.0000528 per 512x512 tile / $0.0001056 per step" |
| Status | **unconfirmed** (model licences permit; Cloudflare Service-Specific Terms for Workers AI and BFL terms not read at source) |
