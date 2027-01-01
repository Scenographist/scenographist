import {
  inspect,
  type Inspection,
  type Finding,
  type Report,
} from "./preflight";

type Requester = typeof fetch;
export async function verifyRemote(
  initial: Inspection,
  token: string | undefined,
  request: Requester = fetch,
): Promise<Report> {
  const { effective: c, intent, options } = initial;
  const allowed = [
    "SESSION_SECRET",
    "PROVIDER_SECRET",
    "PROVIDER_UNCONFIRMED",
    "PROVIDER_PRICE",
    "SAM3D_ENDPOINT",
    "AI_BINDING",
    "CAD_UNIMPLEMENTED",
  ];
  if (
    !intent ||
    initial.report.findings.some(
      (f) => f.level === "error" && !allowed.includes(f.code),
    )
  )
    return initial.report;
  const findings: Finding[] = [];
  const deadline = AbortSignal.timeout(60_000);
  const add = (
    code: string,
    field: string,
    message: string,
    level: Finding["level"] = "error",
  ) => findings.push({ code, field, message, level });
  if (!token) {
    add(
      "CF_TOKEN",
      "CLOUDFLARE_API_TOKEN",
      "A read-scoped Cloudflare API token is required. Its value is never reported.",
    );
    return {
      ...initial.report,
      ok: false,
      remote: "incomplete",
      findings: [...initial.report.findings, ...findings],
    };
  }
  async function get(
    suffix: string,
    label: string,
    query?: Record<string, string>,
    extraHeaders?: Record<string, string>,
  ): Promise<any> {
    if (deadline.aborted) {
      add(
        "CF_TIMEOUT",
        label,
        "Remote metadata verification exceeded its overall time budget.",
      );
      return null;
    }
    const url = new URL(`https://api.cloudflare.com/client/v4/${suffix}`);
    if (query) url.search = new URLSearchParams(query).toString();
    try {
      const response = await request(url, {
        method: "GET",
        redirect: "error",
        headers: { ...extraHeaders, Authorization: `Bearer ${token}` },
        signal: AbortSignal.any([deadline, AbortSignal.timeout(15_000)]),
      });
      if (!response.ok) {
        await response.body?.cancel();
        if (
          response.status === 404 &&
          label === "worker" &&
          intent?.newWorker
        ) {
          add(
            "WORKER_INITIAL",
            "worker",
            "The intent explicitly declares an initial Worker deployment. Runtime smoke evidence is still required.",
            "warning",
          );
          return null;
        }
        add(
          response.status === 403 || response.status === 401
            ? "CF_PERMISSION"
            : response.status === 404
              ? "RESOURCE_MISSING"
              : "CF_READ",
          label,
          "Cloudflare metadata could not be verified. Response details are suppressed.",
        );
        return null;
      }
      const reader = response.body?.getReader();
      if (!reader) throw new Error();
      let length = 0;
      const chunks: Uint8Array[] = [];
      try {
        while (true) {
          const part = await reader.read();
          if (part.done) break;
          length += part.value.length;
          if (length > 4 * 1024 * 1024) throw new Error();
          chunks.push(part.value);
        }
      } catch (error) {
        await reader.cancel().catch(() => {});
        throw error;
      } finally {
        reader.releaseLock();
      }
      const bytes = new Uint8Array(length);
      let at = 0;
      for (const chunk of chunks) {
        bytes.set(chunk, at);
        at += chunk.length;
      }
      const data = JSON.parse(
        new TextDecoder("utf-8", { fatal: true }).decode(bytes),
      );
      if (data.success !== true || data.result === undefined) throw new Error();
      return data;
    } catch {
      add(
        "CF_READ",
        label,
        "Cloudflare metadata read failed or exceeded its bounded JSON budget. Details are suppressed.",
      );
      return null;
    }
  }
  const account = `accounts/${encodeURIComponent(intent.accountId)}`;
  const script = `${account}/workers/scripts/${encodeURIComponent(intent.workerName)}`;
  const settings = await get(`${script}/settings`, "worker");
  let secretNames = initial.secretNames;
  if (settings) {
    const metadata = await get(`${script}/secrets`, "secrets");
    if (metadata) {
      if (!Array.isArray(metadata.result))
        add("CF_SHAPE", "secrets", "Unexpected secret metadata shape.");
      else
        secretNames = [
          ...new Set([
            ...secretNames,
            ...metadata.result
              .map((x: any) => x.name)
              .filter((x: unknown) => typeof x === "string"),
          ]),
        ];
    }
    const b = settings.result?.bindings;
    if (!Array.isArray(b))
      add("CF_SHAPE", "worker", "Worker binding metadata is incomplete.");
    else {
      const db = b.find((x: any) => x.name === "DB"),
        bucket = b.find((x: any) => x.name === "BUCKET"),
        queue = b.find((x: any) => x.name === "GENERATION_QUEUE");
      if (db?.type !== "d1" || (db.database_id ?? db.id) !== intent.databaseId)
        add(
          "LIVE_BINDING",
          "DB",
          "Deployed D1 binding differs from the reviewed target.",
        );
      if (
        bucket?.type !== "r2_bucket" ||
        bucket.bucket_name !== intent.bucketName
      )
        add(
          "LIVE_BINDING",
          "BUCKET",
          "Deployed R2 binding differs from the reviewed target.",
        );
      if (!b.some((x: any) => x.name === "ASSETS" && x.type === "assets"))
        add(
          "LIVE_BINDING",
          "ASSETS",
          "Deployed static assets binding is missing.",
        );
      for (const limiter of c.unsafe?.bindings ?? []) {
        if (
          !b.some(
            (x: any) =>
              x.name === limiter.name &&
              x.type === "ratelimit" &&
              String(x.namespace_id) === String(limiter.namespace_id) &&
              x.simple?.limit === limiter.simple?.limit &&
              x.simple?.period === limiter.simple?.period,
          )
        )
          add(
            "LIVE_BINDING",
            "rateLimits",
            "Deployed rate-limit metadata differs from the reviewed configuration.",
          );
      }
      if (c.ai && !b.some((x: any) => x.name === "AI" && x.type === "ai"))
        add("LIVE_BINDING", "AI", "Deployed AI binding is missing.");
      // Queue metadata exposes its id, checked after resolving the queue below.
      if (queue?.type !== "queue")
        add(
          "LIVE_BINDING",
          "GENERATION_QUEUE",
          "Deployed queue binding is missing.",
        );
      for (const [name, cls] of [
        ["SCENE_GRAPH", "SceneGraph"],
        ["GENERATION_JOB", "GenerationJob"],
      ])
        if (
          !b.some(
            (x: any) =>
              x.name === name &&
              x.type === "durable_object_namespace" &&
              x.class_name === cls &&
              (!x.script_name || x.script_name === intent.workerName),
          )
        )
          add(
            "LIVE_BINDING",
            name,
            "Deployed Durable Object binding is missing.",
          );
      if (
        !b.some((x: any) => x.name === "ENVIRONMENT" && x.text === "production")
      )
        add(
          "LIVE_ENV",
          "ENVIRONMENT",
          "Deployed runtime environment is not production-secure.",
        );
      if (
        !b.some(
          (x: any) =>
            x.name === "PUBLIC_ORIGIN" && x.text === intent.publicOrigin,
        )
      )
        add(
          "LIVE_ORIGIN",
          "PUBLIC_ORIGIN",
          "Deployed public origin differs from the reviewed target.",
        );
    }
  }
  const database = await get(
    `${account}/d1/database/${encodeURIComponent(intent.databaseId)}`,
    "DB",
  );
  if (database && database.result?.uuid !== intent.databaseId)
    add(
      "CF_SHAPE",
      "DB",
      "D1 identity metadata does not match the reviewed target.",
    );
  // A production id copied into a preview config has the right id and the wrong name.
  const databaseName = c.d1_databases?.find((x: any) => x.binding === "DB")?.database_name;
  if (database && (!databaseName || database.result?.name !== databaseName))
    add(
      "D1_NAME",
      "DB",
      "The database with the reviewed id has another name than the config gives it.",
    );
  const jurisdiction = c.r2_buckets?.find(
    (x: any) => x.binding === "BUCKET",
  )?.jurisdiction;
  const bucket = await get(
    `${account}/r2/buckets/${encodeURIComponent(intent.bucketName)}`,
    "BUCKET",
    undefined,
    jurisdiction ? { "cf-r2-jurisdiction": jurisdiction } : undefined,
  );
  if (bucket && bucket.result?.name !== intent.bucketName)
    add(
      "CF_SHAPE",
      "BUCKET",
      "Bucket identity metadata does not match the reviewed target.",
    );
  const queues: any[] = [];
  let complete = false;
  for (let page = 1; page <= 20; page++) {
    const r = await get(`${account}/queues`, "queues", {
      page: String(page),
      per_page: "100",
    });
    if (!r) break;
    if (!Array.isArray(r.result)) {
      add("CF_SHAPE", "queues", "Unexpected queue metadata shape.");
      break;
    }
    queues.push(...r.result);
    const total = r.result_info?.total_pages;
    if (
      typeof total === "number" && Number.isInteger(total) && total > 0
        ? page >= total
        : r.result.length < 100
    ) {
      complete = true;
      break;
    }
  }
  if (!complete)
    add(
      "CF_PAGINATION",
      "queues",
      "Queue inventory is incomplete; absence cannot be inferred.",
    );
  const source = queues.find((x) => x.queue_name === intent.queueName),
    dlq = queues.find((x) => x.queue_name === intent.deadLetterQueue);
  if (complete && (!source || !dlq))
    add(
      "RESOURCE_MISSING",
      "queues",
      "The source queue or dead-letter queue was not found.",
    );
  if (source) {
    const detail = await get(
      `${account}/queues/${encodeURIComponent(source.queue_id)}`,
      "queueConsumer",
    );
    if (detail) {
      const consumers = detail.result?.consumers;
      if (
        !(intent.newWorker && !settings) &&
        (!Array.isArray(consumers) ||
          !consumers.some(
            (x: any) =>
              x.script_name === intent.workerName &&
              (x.dead_letter_queue === intent.deadLetterQueue ||
                x.dead_letter_queue_id === dlq?.queue_id),
          ))
      )
        add(
          "LIVE_CONSUMER",
          "queues",
          "Queue consumer and dead-letter target have not been verified.",
        );
    }
    const binding = settings?.result?.bindings?.find(
      (x: any) => x.name === "GENERATION_QUEUE",
    );
    if (settings && binding?.queue_id !== source.queue_id)
      add(
        "LIVE_BINDING",
        "GENERATION_QUEUE",
        "Deployed queue id differs from the reviewed target.",
      );
  }
  if (c.vars?.AI_GATEWAY_ID) {
    let found = false,
      complete = false;
    for (let page = 1; page <= 20; page++) {
      const r = await get(`${account}/ai-gateway/gateways`, "AI_GATEWAY_ID", {
        page: String(page),
        per_page: "100",
      });
      if (!r) break;
      if (!Array.isArray(r.result)) {
        add("CF_SHAPE", "AI_GATEWAY_ID", "Unexpected gateway metadata shape.");
        break;
      }
      found = r.result.some((x: any) => x.id === c.vars.AI_GATEWAY_ID);
      const total = r.result_info?.total_pages;
      complete =
        typeof total === "number" && Number.isInteger(total) && total > 0
          ? page >= total
          : r.result.length < 100;
      if (found || complete) break;
    }
    if (!found)
      add(
        complete ? "GATEWAY_MISSING" : "CF_PAGINATION",
        "AI_GATEWAY_ID",
        complete
          ? "The configured gateway was not found in this account."
          : "Gateway inventory is incomplete; absence cannot be inferred.",
      );
  }
  // Verifying domain assignment is metadata-only; do not create DNS/routes.
  const origin = new URL(intent.publicOrigin);
  if (intent.pagesProject) {
    const pages = `${account}/pages/projects/${encodeURIComponent(intent.pagesProject)}`;
    const answer = await get(pages, "pagesProject");
    const project = answer?.result;
    // For a first deploy the Worker comes before Pages has anything to pass on.
    // Never in production: there it would let a mistyped Worker name through to its database.
    const first = intent.target === "preview" && intent.newWorker && !settings;
    if (answer && (project?.name !== intent.pagesProject || !Array.isArray(project.domains)))
      add("CF_SHAPE", "pagesProject", "Unexpected Pages project metadata shape.");
    else if (project) {
      if (!project.domains.includes(origin.hostname))
        add(
          "LIVE_ROUTE",
          "pagesProject",
          "The Pages project does not serve the reviewed public origin.",
        );
      // The project's own pages.dev address has no separate status.
      else if (origin.hostname !== project.subdomain) {
        const domain = await get(
          `${pages}/domains/${encodeURIComponent(origin.hostname)}`,
          "pagesProject",
        );
        if (domain && (domain.result?.name !== origin.hostname || domain.result?.status !== "active"))
          add(
            "LIVE_ROUTE",
            "pagesProject",
            "The reviewed public origin is attached to the Pages project but is not active.",
          );
      }
      // The deploy steps use `--branch main`; on another production branch that makes a preview.
      if (project.production_branch !== "main")
        add(
          "PAGES_BRANCH",
          "pagesProject",
          "The production branch of the Pages project is not main, so a deploy would not reach the live site.",
        );
      const live = project.canonical_deployment;
      if (first && live === null)
        add(
          "PAGES_INITIAL",
          "pagesProject",
          "The Pages project has no deployment yet. Deploy it after the Worker, then run this check again without newWorker.",
          "warning",
        );
      else if (live?.environment !== "production" || (live.uses_functions ?? project.uses_functions) !== true)
        add(
          "PAGES_DEPLOYMENT",
          "pagesProject",
          "The Pages project has no production deployment with Functions, so nothing passes /api on.",
        );
      // The binding that cloudflare-pages/functions/api passes requests to.
      const api = project.deployment_configs?.production?.services?.SCENOGRAPHIST_API;
      if (
        !(first && live === null && !api) &&
        (api?.service !== intent.workerName ||
        (api.environment ?? "production") !== "production" ||
        api.entrypoint)
      )
        add(
          "LIVE_BINDING",
          "SCENOGRAPHIST_API",
          "The Pages project does not pass /api to the reviewed Worker.",
        );
    }
    // A Worker on the same address would answer instead of Pages.
    const domains = await get(`${account}/workers/domains`, "origin", {
      hostname: origin.hostname,
    });
    const host = (name: unknown) => String(name).toLowerCase().replace(/\.$/, "");
    if (domains && !Array.isArray(domains.result))
      add("CF_SHAPE", "origin", "Unexpected Worker domain metadata shape.");
    else if (domains?.result.some((x: any) => host(x?.hostname) === host(origin.hostname)))
      add(
        "PAGES_ROUTE",
        "routes",
        "A Worker has the reviewed public origin as its own domain, so Pages does not serve it.",
      );
  } else if (c.workers_dev && origin.hostname.endsWith(".workers.dev")) {
    const sub = await get(`${account}/workers/subdomain`, "origin");
    if (
      sub &&
      origin.hostname !==
        `${intent.workerName}.${sub.result?.subdomain}.workers.dev`
    )
      add(
        "LIVE_ROUTE",
        "routes",
        "workers.dev origin does not match the selected account and Worker.",
      );
    if (settings) {
      const enabled = await get(`${script}/subdomain`, "origin");
      if (enabled && enabled.result?.enabled !== true)
        add(
          "LIVE_ROUTE",
          "routes",
          "The selected Worker workers.dev endpoint is not enabled.",
        );
    }
  } else {
    const domains = await get(`${account}/workers/domains`, "origin", {
      service: intent.workerName,
      hostname: origin.hostname,
    });
    if (
      domains &&
      !(intent.newWorker && !settings) &&
      (!Array.isArray(domains.result) ||
        !domains.result.some(
          (x: any) =>
            x.service === intent.workerName &&
            x.hostname === origin.hostname &&
            x.enabled !== false,
        ))
    )
      add(
        "LIVE_ROUTE",
        "routes",
        "Custom-domain assignment is not verified. Zone route-only deployments need separate owner verification.",
      );
  }
  // Ignore unknown secret names: never echo account metadata into a report.
  const known = new Set([
    "SESSION_SECRET",
    "SESSION_SECRET_PREVIOUS",
    "GOOGLE_CLIENT_SECRET",
    "X_CLIENT_SECRET",
    "STRIPE_SECRET_KEY",
    "STRIPE_WEBHOOK_SECRET",
    "MESHY_API_KEY",
    "TRIPO_API_KEY",
    "WORLDLABS_API_KEY",
    "SAM3D_API_KEY",
    "SUPER_ADMIN_BOOTSTRAP_SHA256",
    "READINESS_SECRET",
    "EXPORT_VALIDATION_SECRET",
    "ALERT_WEBHOOK_URL",
    "GOOGLE_CLIENT_ID",
    "X_CLIENT_ID",
  ]);
  const final = inspect({
    ...options,
    secretNames: secretNames.filter((x) => known.has(x)),
  }).report;
  final.findings.push(...findings);
  final.ok = !final.findings.some((f) => f.level === "error");
  final.remote = final.ok ? "verified" : "incomplete";
  return final;
}
