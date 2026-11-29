# AutoAgents on Fly Sprites

AutoAgents is a personal agent runtime designed to take on open-ended work. A lead agent plans the job, chooses tools, and assembles a team when parts of the work can proceed independently. Each specialist can break its assignment into smaller tasks. The lead combines the results, checks them against the original goal, and returns the finished work with evidence.

## Target architecture

```mermaid
flowchart TD
    Goal["Your goal and constraints"]

    subgraph Sprite["Private Fly Sprite"]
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
        Workspace["Linux workspaces<br/>Files, Git, commands, builds, tests"]
        Codex["Codex runner"]
        State[("SQLite<br/>Task tree, events, checkpoints")]

        Lead --> Research
        Lead --> Build
        Lead --> Verify
        Lead -.-> Tools
        Research -.-> Tools
        Code -.-> Tools
        Verify -.-> Tools
        Tools --> Workspace
        Tools --> Codex
        Lead <--> State
    end

    Goal --> Lead
    Tools --> Models["Model provider APIs"]
    Tools --> GitHub["Native Sprites GitHub connector"]
    Lead --> Result["Verified deliverables and supporting evidence"]
```

Solid arrows within the tree show work assigned downward. Each child sends its result and evidence back to its parent. Dotted lines show examples of tool access. Every agent, including the leaves shown here, can request child agents and use tools allowed for its task. The roles and number of branches are determined by the goal.

## Runtime

- **Delegation.** Each child gets a narrower objective, an expected result, and a work budget. The scheduler runs independent branches in parallel and queues more work as execution slots open.
- **Tools.** The initial tool set reads a configured GitHub repository or a Fly.io application count through a native Sprites connector. Agents can save selected GitHub Markdown sections with source provenance and verify saved files by content and hash. The model backend can use Codex, an OpenAI-compatible Sprites model connector, or Ollama on the same Sprite.
- **State.** The service records the agent tree, decisions, tool receipts, and results in SQLite on persistent storage. An interrupted run retains its records and files for inspection. On Sprites, a task hold keeps compute active during a background run.
- **Review.** The owner can publish a completed run to the read-only review page after reviewing its contents. The operator API is bound to the Sprite’s loopback interface and requires a bearer token.

## Run on a Sprite

Use Node 24 and copy the project to the Sprite. Create a private `.env` based on [`.env.example`](.env.example). Generate a unique operator token and authorize the model backend. Set the exact GitHub gateway URL and allowed repository, or configure the Fly.io Machines connector and set `FLY_ORG_SLUG`. Set `SPRITE_TASK_HOLD=1` on the hosted Sprite.

```sh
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

The Sprite URL serves the published review at `/review`. Configure who can reach the URL through Fly. The page renders the approved run from the service without granting operator access.

To request a deterministic Markdown deliverable after the agents finish gathering sources, pass a JSON file as the second argument to `start`. Specify `name`, a repository-relative Markdown `path`, exact second-level `headings`, and the literal `requiredText` strings to check. The engine reads through the GitHub connector, then the runtime assembles and checks the file and records each tool receipt.

The [SDK example](examples/sdk-brief.txt) uses the GitHub connector with `GITHUB_REPOSITORY=superfly/sprites-js` and exercises nested delegation with `MIN_COMPLETED_DEPTH=2`. Run it with `npm run operator -- start examples/sdk-brief.txt examples/sdk-deliverable.json`.

`npm test` checks nested delegation, overlapping workers, tool limits, and cancellation against a deterministic provider fixture. The preflight script tests real provider and connector access from the target environment.
