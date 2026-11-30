# AutoAgents on Fly Sprites

AutoAgents is a personal agent runtime designed to take on open-ended work. A lead agent plans the job, chooses tools, and assembles a team when parts of the work can proceed independently. Each specialist can break its assignment into smaller tasks. The lead combines the results, checks them against the original goal, and returns the finished work with evidence.

## Architecture

```mermaid
flowchart TD
    Goal["Your goal and constraints"]

    subgraph Sprite["Fly Sprite"]
        Lead["Master agent<br/>Plan, delegate, synthesize, verify"]

        subgraph Tree["Agent tree"]
            Research["Research specialist<br/>May delegate"]
            Build["Build specialist<br/>May delegate"]
            Verify["Verification specialist<br/>May delegate"]
            Sources["Source-checking sub-agent<br/>May delegate"]
            Code["Implementation sub-agent<br/>May delegate"]
            Tests["Test-writing sub-agent<br/>May delegate"]

            Research --> Sources
            Build --> Code
            Build --> Tests
        end

        Tools["Scoped tool access"]
        Workspace["Linux workspace<br/>Saved and verified files"]
        Inference["Model adapter<br/>OpenAI GPT-6.2 Sol via Sprites"]
        State[("SQLite<br/>Task tree, events, receipts")]

        Lead --> Research
        Lead --> Build
        Lead --> Verify
        Lead -.-> Tools
        Research -.-> Tools
        Code -.-> Tools
        Verify -.-> Tools
        Tools --> Workspace
        Lead --> Inference
        Lead <--> State
    end

    Goal --> Lead
    Tools --> GitHub["Native Sprites GitHub connector"]
    State --> Feed["Read-only activity feed and approved artifacts"]
    Feed --> Browser["Browser<br/>Homepage, live studio, and run review"]
```

Solid arrows within the tree show work assigned downward. Each child sends its result and evidence back to its parent. Dotted lines show examples of tool access. Every agent, including the leaves shown here, can request child agents and use tools allowed for its task. The roles and number of branches are determined by the goal.

## Runtime

- **Delegation.** Each child gets a narrower objective, an expected result, and a work budget. The scheduler runs independent branches in parallel and queues more work as execution slots open.
- **Tools.** The initial tool set reads a configured GitHub repository or a Fly.io application count through a native Sprites connector. Agents can save selected GitHub Markdown sections with source provenance and verify saved files by content and hash. The model backend can use Codex, an OpenAI-compatible Sprites model connector, or Ollama on the same Sprite.
- **State.** The service records the agent tree, decisions, tool receipts, and results in SQLite on persistent storage. An interrupted run retains its records and files for inspection. On Sprites, a task hold keeps compute active during a background run.
- **Studio.** The spatial canvas fills the viewport. Agents deploy outward along three axes, and the browser animates assignments, tool activity, verification, and returned results. Floating controls open run activity, output, camera views, and replay. Every agent opens a menu for its action history, assignment, sources, files, and camera focus. Inspection follows the visible point in the run.
- **Review.** The owner can publish a completed run to the read-only review page after checking its contents. The operator API is bound to the Sprite’s loopback interface and requires a bearer token.

## Run on a Sprite

Use Node 24 and copy the project to the Sprite. Create a private `.env` based on [`.env.example`](.env.example). Generate a unique operator token and authorize the model backend. Set the exact GitHub gateway URL and allowed repository, or configure the Fly.io Machines connector and set `FLY_ORG_SLUG`. Set `SPRITE_TASK_HOLD=1` on the hosted Sprite.

```sh
npm ci --omit=dev
node --env-file=.env scripts/preflight.mjs
sprite-env services create autoagents --cmd /bin/bash \
  --args /home/sprite/autoagents/deploy/start-sprite.sh --http-port 8080
```

From the Sprite, start a run with a plain-text goal file. Inspect the complete run or publish it after checking the artifact and tool evidence.

```sh
npm run operator -- start /path/to/goal.txt
npm run operator -- inspect RUN_ID --wait
npm run operator -- publish RUN_ID
```

The [homepage](https://axisagent.cc/) replays the featured run in Studio’s 3D agent space. [Studio](https://axisagent.cc/studio) opens with an empty workspace in a new browser session, then streams the visitor’s own run. [Run review](https://axisagent.cc/review) shows the approved tree, tool receipts, and downloadable artifacts. [Demo](https://axisagent.cc/demo) is the screen recording library. All pages and the event stream are served by the same Sprite. The browser handles animation locally.

Cloudflare’s [Single Redirect rule](deploy/cloudflare/direct-sprite-redirect.json) forwards browser entry pages on `axisagent.cc` and `www.axisagent.cc` to the same path and query on the [Sprite’s HTTPS address](https://mcp-autoagents-hacksgiving-b4yjd.sprites.app/). The rule works on Cloudflare Free and executes before the Worker. The password gate, agent service, application files, SQLite journal, uploads, downloads, and live events all run on the Sprite. For inference, Axis calls GPT-6.2 Sol at medium reasoning through the Sprite’s OpenAI connector. Axis schedules delegates and executes tools on the Sprite. OpenAI requests use the standard tier, with up to 32 model calls per run and completion limits of 2,400 tokens per call or 3,600 for file work. If Cloudflare DNS or the edge is unavailable, open the Sprite address directly. Existing branded-host sign-ins require one fresh unlock on the Sprite hostname because session cookies are host-scoped.

The Cloudflare Worker deployment remains available for rollback and legacy requests. To roll back the entry routing, disable the `axis_sprite_continuity` rule in the zone’s `http_request_dynamic_redirect` entry point ruleset. With the Cloudflare CLI, use `cf rulesets entrypoint get` to identify the rule and `cf rulesets rules update` with the full rule body and `enabled` set to `false`. To deploy changes to the standby Worker, use the Cloudflare CLI.

```sh
cd deploy/cloudflare
node prepare.mjs
cf deploy --prebuilt --zone axisagent.cc
```

Run `node deploy/smoke.mjs` to verify both entry domains, TLS, the direct password gate, and Sprite health and readiness. The [availability workflow](.github/workflows/judging-availability.yml) runs the same checks from GitHub through December 2, 2026 Central time and supports manual dispatch. Readiness verifies the SQLite schema is queryable and checks the configured model’s metadata for OpenAI or its local installation for Ollama. These checks do not spend model tokens. The Sprite wakes on request and renews a native task hold while an agent run is active.

To request a deterministic Markdown deliverable after the agents finish gathering sources, pass a JSON file as the second argument to `start`. Specify `name`, a repository-relative Markdown `path`, exact second-level `headings`, and the literal `requiredText` strings to check. The engine reads through the GitHub connector, then the runtime assembles and checks the file and records each tool receipt.

The [SDK example](examples/sdk-brief.txt) uses the GitHub connector with `GITHUB_REPOSITORY=superfly/sprites-js` and exercises nested delegation with `MIN_COMPLETED_DEPTH=2`. To stream the example to signed-in visitors, set `STUDIO_LIVE_ENABLED=1` and start it from the Sprite.

```sh
npm run operator -- start examples/sdk-brief.txt examples/sdk-deliverable.json --live
```

Live sharing accepts this exact public brief and deliverable. The event stream includes lifecycle status and allowed tool receipts. Completed artifacts become visible after owner publication.

### Website access and Studio runs

Set `AXIS_SITE_PASSWORD` to a separate password of 20 to 256 characters in the Sprite’s private environment. Visitors unlock the site to browse all four pages and start free-form runs in Studio. Their browser stays signed in for up to seven days. The Sprite enforces this check on pages, assets, and APIs, including requests to its generated hostname. Studio keeps each run, its journal, and its artifacts in the initiating session. The model can use the configured public GitHub repository and the run’s own file tools. Studio permits a single active run on the Sprite and keeps its output out of the shared review feed.

### Demo recordings

Place the finished H.264 MP4s in `$DATA_DIR/demo` as `recording-1.mp4`, `recording-2.mp4`, and optionally `recording-3.mp4`. Move each complete file into place after upload. The next Demo page load displays the available recordings. The site password also protects the streams, and the player supports native fullscreen and seeking.

### Voice in Studio

The microphone opens a private ElevenLabs conversation. Spoken requests enter the same Axis composer as written requests, and completed run summaries come back as speech. Follow-up turns carry recent context for the current voice session.

Grant the selected Sprite access to the native ElevenLabs connector and set `ELEVENLABS_AGENT_ID` to a private ElevenAgents relay. Set the relay’s custom model API type to Chat Completions and its base URL to `https://mcp-autoagents-hacksgiving-b4yjd.sprites.app/api/studio/voice/relay/v1`. ElevenLabs appends `/chat/completions`. Allow client custom LLM extra parameters and disable backup models. The Sprite issues short-lived conversation credentials and authorizes reply playback against the owning Studio run. Axis uses its configured inference backend for the task.

### Files in Studio

Use the **+** beside the composer or drop files onto it. A run accepts up to four files of 5 MiB each. Supported formats include PDF, Word (DOCX), Excel (XLSX), PowerPoint (PPTX), CSV, TSV, text, Markdown, JSON, PNG, JPEG, and WebP.

The Sprite extracts document text, spreadsheet cells and slide text. Axis can send an uploaded photo or a rasterized PDF page to the existing Qwen vision model. The run journal records the file and section read. **Sources** shows the attached files. **Output** shows generated files, with downloads and previews for PDFs, documents, and tables.

Ask for an output such as `report.pdf`, `brief.docx`, `data.xlsx`, or a bar or line chart in `chart.png`. Axis also writes CSV, TSV, Markdown, plain text, JSON, and static HTML. The Sprite renders exports with the project’s pinned Node packages. Verification reopens the actual file before checking its hash, text for documents, or decoded pixels and dimensions for charts. Uploaded files and generated outputs from that run are available only to its Studio session.

The `calculate` tool handles arithmetic, percentages, and descriptive statistics. For CSV, TSV, and Excel uploads within the analysis limits, `summarize_table` computes statistics across the data rows and reports blanks and nonnumeric cells separately. The model receives these tools alongside the formats and connectors available to the current run.

See the [animation library review](docs/motion-review.md) for the choices behind the interface. `npm test` covers delegation, concurrency, tools, cancellation, and the public activity stream. The preflight script checks real provider and connector access from the target environment.
