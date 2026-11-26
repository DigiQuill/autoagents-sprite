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

## Runtime design

- **Delegation.** Each child gets a narrower objective, an expected result, and a work budget. The scheduler runs independent branches in parallel and queues more work as execution slots open.
- **Tools.** Agents can inspect and edit files, run commands and tests, and call approved model and connector APIs. Tasks that edit code use separate Git worktrees. Verification can run against a clean checkout of the work.
- **State.** The Sprite service records the agent tree, results, and checkpoints in SQLite on persistent storage. The runtime uses saved state to resume work and stream progress after a reconnect. The operator can send guidance to a branch or cancel it.
- **Configuration.** Configure model selection, parallelism, work budgets, workspace paths, and the GitHub connector's permitted repositories. The service uses Fly's Tasks API to hold the Sprite awake during active background work.

This initial repository contains the architecture for the planned Sprite runtime. The [AutoAgents Owner pilot](https://gitlab.com/keatwill/agent-foundation/-/blob/8c3f2be348df55379efd3fbeba9657dc776a8506/docs/owner-pilot-architecture.md) is the reference for run state, specialist delegation, and the Codex runner.
