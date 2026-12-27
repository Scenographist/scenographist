# When the service is in trouble (#1326)

**Status: a draft for the owner to accept.** The steps were walked through on a local Worker only. The targets and response times below are proposals, and no person is named yet (#1356). [Alerts](super-admin.md#alerts-1123) are off until the owner sets a destination.

Security incidents (stolen access, a leaked secret) follow [incident-response.md](incident-response.md) instead.

## How bad is it

| Level | Means | Proposed first response | Proposed updates to customers |
| --- | --- | --- | --- |
| 1 | People cannot sign in or open their work, work may be lost, or someone may see another person's work | 15 minutes, at any hour | Every 30 minutes |
| 2 | Something paid for does not work for many people: saving, generation, export, payment | 1 hour, 08:00-20:00 | Every 2 hours |
| 3 | One feature is slow or fails for some; there is another way | 1 working day | Once, and when it is fixed |
| 4 | Nobody is stopped | Next planned work | None |

If in doubt, pick the worse level and lower it later. Response times need someone on duty, so they hold only once #1356 names people.

## First ten minutes, whatever it is

1. Write down the time and what was seen. Start a record from the template below.
2. Look at `/admin`: which section is degraded, and since when. If `/admin` does not open, ask `/api/health` (does the Worker answer?) and then `/api/ready` with its secret (which part fails?). See [the deep readiness check](deployment.md#deep-readiness-check).
3. Look at [Cloudflare's status page](https://www.cloudflarestatus.com/) and at when the last deployment was. A problem that began with a deployment is a reason to [roll back](deployment.md#rollback).
4. Set the level. For level 1 or 2, post a notice at `/admin/notices`.
5. If carrying on makes it worse, use the smallest pause at `/admin/switches` that stops the harm.
6. Never delete, replay or edit data to make a symptom go away.

## Cloudflare is down

**Seen:** the site does not load, or `/api/health` does not answer, and Cloudflare reports a problem.

1. There is nothing to restart. Do not deploy: a deployment during an outage can stop half way.
2. **Notices in the app will not show either.** Customers need a place outside Cloudflare. There is none until the owner chooses a status page (#1323). Until then, email is the only way.
3. When it is back: open `/api/ready`, then follow **After any outage** below.

## The database is down

**Seen:** `/api/health` answers, `/api/ready` is a 503 with `checks.database` failed, and most pages show an error. Notices and pause switches live in the database, so neither works.

1. Check Cloudflare's status page for D1.
2. "Overloaded" in the Worker's logs means too many or too slow queries, not an outage. Look for a new release or one account sending many requests.
3. Do not restore a backup because the database cannot be reached. A restore is for lost or wrong data, and it loses everything saved since the copy.
4. Nothing accepted is thrown away meanwhile:
   - A generation job checks again every minute until the database answers.
   - Exports are picked up by their own timer and by the hourly job.
   - A queue message that cannot be handled waits in the dead-letter queue for up to almost three days.
   - Stripe sends its messages again for up to three days.
5. When it is back, follow **After any outage**.

## The queue is stuck

**Seen:** `/admin` marks jobs or exports degraded because the oldest has waited too long, or shows dead letters.

1. See whether anything finishes. If some work finishes, it is slow, not stuck.
2. If one generator fails, pause only that one: `generation.<provider>`, see [the switches](super-admin.md#pause-switches-and-read-only-mode-1329). If everything waits, pause generation, so people are told instead of queued behind it.
3. Check in Cloudflare whether delivery was paused and whether the Worker is still the queue's consumer.
4. **Do not replay or purge the queue.** A waiting job sends itself again every minute for about four hours. After that it ends as failed and has to be started again. A pause does not stop that clock, so a queue stuck for longer means failed jobs to tell people about. See [queue failures](deployment.md#queue-failures-and-dlq-recovery).
5. End the pause when the oldest waiting time falls.

## Stripe's messages fail

**Seen:** Stripe reports failing deliveries, or someone paid and their plan did not change.

1. Read the answer Stripe shows for the delivery:

   | Answer | Means | Do |
   | --- | --- | --- |
   | 400 | The signature was refused, or was more than five minutes old | The signing secret here does not match the one in Stripe. The owner sets the right one |
   | 503, "not configured" | The signing secret or the Stripe key is missing | The owner sets it |
   | 503, saving is paused | Read-only mode is on | End it. Stripe sends the message again |
   | 500, 502 or 503, other | The database, or Stripe itself, could not be read | Follow the database steps |

2. Pause checkout if new payments are not being recorded.
3. When it works, let Stripe send the messages again, or send them again from Stripe. Repeating one is safe: each is acted on once.
4. Never change a plan by hand in the database.

## The render farm is down

There is no farm in production yet, so this could only be read, not walked through. Pausing a pool has no button yet either: see [gpu-runbooks.md](gpu-runbooks.md).

1. Jobs that need the farm wait, and a job whose machine stopped is given to another machine.
2. Pause what needs the farm, so nobody pays for work that cannot start.
3. If a machine may have been taken over, treat it as a security incident.

## After any outage

1. `/api/ready` is a 200. Its `schedule` part can stay failed until the next hourly job has worked.
2. In `/admin`, waiting work is going down and there are no new dead letters.
3. Run the **Recovery check** in `/admin`. It lists saved work whose file is missing.
4. Look up each dead letter's job or export. A job still queued sends itself again until about four hours have passed; one that failed has to be started again.
5. End every pause, then end the notice and post one that says it is over.
6. For level 1 or 2, write the review within five working days.

## Messages to customers

Replace the words in capitals. Say only what is known. Never name a customer, or a cause that is not confirmed.

- **Started:** `Since TIME UTC, WHAT DOES NOT WORK. Work you already saved is safe. We are looking into it and will write again by TIME UTC.` Leave out the sentence about saved work until it has been checked.
- **Still going on:** `WHAT DOES NOT WORK is still not working. WHAT STILL WORKS. We will write again by TIME UTC.`
- **Over:** `WHAT DID NOT WORK works again since TIME UTC. WHAT PEOPLE SHOULD DO, or: You do not need to do anything.`
- **Planned work:** `On DATE from TIME to TIME UTC, WHAT will not be available. Please save your work before then.`

## The review afterwards

Copy this into a new issue. It is about what happened, not about who did it.

```markdown
**Level and times (UTC):** started, noticed, first message, over
**Who was affected, and how many** (counts only, no names)
**What happened,** in order
**Why**
**Why it was noticed when it was,** and what would have shown it sooner
**What helped, and what got in the way**
**Changes:** each with an issue and an owner
```

## Targets

Proposed. **None has been measured in production,** so none can be shown as met.

| Target | Proposed | Can be measured with |
| --- | --- | --- |
| The app answers and can open work | 99.5% of minutes in a month | An outside check of `/api/ready` once a minute. Not set up (#1323) |
| Requests that fail with a server error | Under 0.5% in a day | `/admin`, API section: requests and server errors |
| Jobs and exports start | 95% within 5 minutes | `/admin` shows only the oldest waiting now. The share is not recorded |
| How long a request takes | Not proposed: there is no production figure to start from | Not recorded |

## What was walked through

`worker/test/service-incidents.test.ts`, on a local Worker with made-up data. This is a rehearsal of what the system does, not of people.

| Case | What was seen |
| --- | --- |
| The database goes away with a job waiting, then returns | The Worker still answers, the check names the database, the job is sent by itself afterwards |
| The queue stops | The console says so; a pause refuses new work with the reason; the waiting job is kept |
| Stripe's message arrives with a wrong secret, then during an outage, then again | Refused, then failed so that Stripe retries, then accepted once |
| Cloudflare down, farm down | **Not possible locally** |
| Anything on staging or production | **Not run** |
