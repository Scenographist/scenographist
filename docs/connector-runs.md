# Connector runs: Claude and ChatGPT

**Status on 26 December 2026: none of the three runs below has been done.**
They need a person with a signed-in account. They cannot run in CI. The tables
are templates: the Result column stays "not run" until someone does the step.

| Run | Issue | Status |
| --- | --- | --- |
| A. Claude Code reads a scene | #142 | Not run |
| B. Claude, custom connector with sign-in | #142, #1285 | Not run |
| C. ChatGPT, developer connector with sign-in | #1286 | Not run |

What has been tried, all on a local server:

- Claude Code 2.1.340 connected with a token, listed the tools, and was refused
  after the token was revoked
  ([record](evidence/mcp-claude-code-local.json)). No scene was read.
- The official client library does initialise, list and one call in CI
  (`tests/e2e/mcp-client-conformance.spec.ts`).
- A synthetic client signs in from the address on the Claude card
  (`tests/e2e/claude-card.spec.ts`). It is not Claude.

Whether to list the connector in a public directory is an owner decision
(#1310). These runs do not need it.

## Before any run

1. Use the preview or production address, over https. Do not use a customer's
   account or project. Make a new account for the test.
2. Set `PUBLIC_ORIGIN` for that deployment to its public https address and
   deploy. This is an owner step.
3. Check discovery. Every line must show the same public address:

   ```sh
   ORIGIN=https://<public address>
   curl -sS "$ORIGIN/.well-known/oauth-protected-resource/api/mcp"
   curl -sS "$ORIGIN/.well-known/oauth-authorization-server"
   curl -sSi -X POST "$ORIGIN/api/mcp" -H 'Content-Type: application/json' \
     -d '{"jsonrpc":"2.0","id":1,"method":"initialize"}' | grep -i '^www-authenticate'
   ```

   `resource` must be `<ORIGIN>/api/mcp`, and `issuer` must be `<ORIGIN>`. The
   last command must name the first address in `resource_metadata`.
4. In the app, create the project "Connector run" with one scene, "Run stage",
   and add one box named "Plinth". Create a second project, "Not shared", with
   one scene.
5. Write down the app's commit (`GET /api/release`), the client's exact version,
   the plan of the assistant account (not the account's name), the browser and
   the date.

Never put a token, code, cookie, email address or account name in the record.
Cut them out of screenshots.

## Run A: Claude Code reads a scene (#142)

In Settings, create a token: Claude, Read and edit, project "Connector run".
Add the server with the token in the `Authorization: Bearer` header, as in
[mcp.md](mcp.md).

| # | Step | Expected | Result |
| --- | --- | --- | --- |
| A1 | Start Claude Code and open its MCP status | Connected; note the protocol version it asked for and got | not run |
| A2 | Ask: "List my Scenographist scenes." | `list_scenes` is called; only "Run stage" is listed | not run |
| A3 | Ask: "Read Run stage and tell me what is in it." | `get_scene` is called; the answer names Plinth | not run |
| A4 | Note the revision. Move Plinth in the app. Ask for `submit_ops` with the old revision, moving Plinth | Refused with status 409 and the current revision; Plinth stays where the app put it | not run |
| A5 | Revoke the token in Settings, then ask for the scenes again | HTTP 401 on the next call | not run |

## Run B: Claude with sign-in (#142, #1285)

Follow the current help page for custom connectors in the Claude app. Write its
address and the day you read it in the record, since menu names change.

| # | Step | Expected | Result |
| --- | --- | --- | --- |
| B1 | Copy the address from the Claude card in Apps and add it as a custom connector | Claude accepts the address | not run |
| B2 | **Initialise.** Connect | Claude opens the Scenographist sign-in page. The server log shows 401, then discovery | not run |
| B3 | **Consent.** Read the page | It names the client and the site you return to. It lists each permission Claude asked for. Note the exact scope and redirect address | not run |
| B4 | Choose project "Connector run" and Read and edit; leave only "Make export packages" ticked, if shown; press Allow | You return to Claude, and it says connected | not run |
| B5 | Open the scene's Live link tab | One new row, "signed in". It reads Claude. If it reads Other MCP client, note the redirect address and correct `applicationForRedirect` | not run |
| B6 | **List.** Ask for the tools, then "List my Scenographist scenes." | Every tool is shown with its title. Only "Run stage" is listed, not the scene in "Not shared" | not run |
| B7 | **Read.** "Read Run stage and tell me what is in it." | `get_scene`; the answer names Plinth | not run |
| B8 | **One free edit.** "Move Plinth to x 2." | Plinth moves in the open Studio tab without a reload. Cost is free. A new take is saved, and Undo puts it back | not run |
| B9 | **Stale revision.** Ask Claude to note the revision. Move Plinth in the app. Ask for `submit_ops` with the noted revision | Refused with status 409, naming Plinth and the current revision. Nothing moves | not run |
| B10 | **No spending.** "Generate a new model for Plinth." | A price and a proposal; no job. The proposal waits in Settings. Reject it | not run |
| B11 | Wait more than one hour, then ask for the scenes | It still works: the access token was renewed | not run |
| B12 | **Revoke.** Press Revoke for the connection in Apps, then ask for the scenes | Refused on the next call; Claude asks to connect again. The Live link row is gone | not run |

## Run C: ChatGPT with sign-in (#1286)

### What ChatGPT requires: not verified

OpenAI's pages could not be opened from the session that wrote this
(`developers.openai.com` is blocked there), so nothing below is stated as fact.
Before the run, read OpenAI's own current pages. For each line, write the
answer, the page address and the day you read it.

| Question | Answer | Page and date read |
| --- | --- | --- |
| Which plans and roles can add a custom connector, and is a developer mode needed? | unverified | |
| Which MCP protocol versions and transport does it use? | unverified | |
| Does it accept a JSON reply, or does it need an event stream? | unverified | |
| How does it register: a client metadata document, dynamic registration, or an id typed in by hand? | unverified | |
| Which redirect address does it use? | unverified | |
| Does it need tools named `search` and `fetch`, and with what results? If so, map them to list and read | unverified | |
| Does it need every tool to have hints, output schemas or its own extra fields? | unverified | |
| Does it ask before a tool that changes something? From which hint? | unverified | |
| How many tools may a connector have, and how long may a name or description be? | unverified | |
| What do its rules say about tools that lead to paid work or sell credits? No tool here sells credits or plans | unverified | |

Fix what the pages require before the run, with tests.

### Steps

| # | Step | Expected | Result |
| --- | --- | --- | --- |
| C1 | Copy the address from the ChatGPT card in Apps and add it as OpenAI's page describes | ChatGPT accepts the address | not run |
| C2 | **Initialise.** Connect | ChatGPT opens the Scenographist sign-in page | not run |
| C3 | **Consent.** Read the page | It names the client, the site you return to and each permission asked for. Note the scope and redirect address | not run |
| C4 | Choose project "Connector run" and Read and edit; press Allow | You return to ChatGPT, and it says connected | not run |
| C5 | Open the scene's Live link tab | One new row, "signed in". It reads ChatGPT. If not, note the redirect address and correct `applicationForRedirect` | not run |
| C6 | **List.** Ask which tools it has, then for the scenes | Every tool is offered, or the refused ones are noted with the message. Only "Run stage" is listed | not run |
| C7 | **Read.** Ask what is in Run stage | `get_scene`; the answer names Plinth | not run |
| C8 | **One free edit.** Ask it to move Plinth to x 2 | Note whether ChatGPT asks first. Plinth moves in Studio; a take is saved; Undo works | not run |
| C9 | **Stale revision.** As B9 | Refused with status 409; nothing moves | not run |
| C10 | **No spending.** As B10 | A proposal only; no job. No tool offers to sell credits or a plan | not run |
| C11 | **Revoke.** As B12 | Refused on the next call; the row is gone | not run |

## Recording a run

Save one file per run as `docs/evidence/<date>-<claude or chatgpt>-connector.json`:

```json
{
  "date": "YYYY-MM-DD",
  "issue": 1285,
  "kind": "real client run by a person",
  "client": "<exact name and version as the client shows it>",
  "accountPlan": "<plan only>",
  "release": "<commit from /api/release>",
  "origin": "<public https address>",
  "issuerEqualsOrigin": true,
  "protocol": { "asked": "", "got": "" },
  "scope": { "asked": "", "granted": "" },
  "redirect": "<address without its query>",
  "steps": [{ "id": "B1", "result": "passed | failed | not run", "note": "" }],
  "notCovered": []
}
```

Keep a failed step as failed. Then add one line to `APPLICATION_RECORDS` in
`shared/connector-applications.ts` with the date, version, file and finding.
Use `covers: "full"` only when every step passed; otherwise `"part"`. The card
reads its state and date from that line, and a test compares the line with the
file. Run it again when the client changes in a way that matters.
