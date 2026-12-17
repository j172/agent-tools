---
name: to-tickets
description: Break a plan, spec, or the current conversation into a set of tracer-bullet tickets, each declaring its blocking edges, published to the configured tracker (edges as text in one file per ticket locally, or native blocking links on a real tracker).
disable-model-invocation: true
---

# To Tickets

Break a plan, spec, or conversation into a set of **tickets**: tracer-bullet vertical slices, each declaring the tickets that **block** it.

The issue tracker and triage label vocabulary should have been provided to you. If not, tell the user to run `/setup-matt-pocock-skills`.

**Project config:** read `PROJECT.md` beside this file (copied from `PROJECT.example.md`, filled in per project). It holds the project-specific values: ticket and queue paths, forbidden-path list, linter command, queue helper command. This file stays project-neutral; edit it only in the agent-tools repo and re-copy.

## Process

### 1. Gather context

Work from whatever is already in the conversation context. If the user passes a reference (a spec path, an issue number or URL) as an argument, fetch it and read its full body and comments.

### 2. Explore the codebase (optional)

If you have not already explored the codebase, do so to understand the current state of the code. Ticket titles and descriptions should use the project's domain glossary vocabulary, and respect ADRs in the area you're touching.

Look for opportunities to prefactor the code to make the implementation easier. "Make the change easy, then make the easy change."

### 3. Draft vertical slices

Break the work into **tracer bullet** tickets.

<vertical-slice-rules>

- Each slice cuts a narrow but COMPLETE path through every layer (schema, API, UI, tests): vertical, NOT a horizontal slice of one layer
- A completed slice is demoable or verifiable on its own
- Each slice is sized to fit in a single fresh context window
- Any prefactoring should be done first

</vertical-slice-rules>

Give each ticket its **blocking edges**: the other tickets that must complete before it can start. A ticket with no blockers can start immediately.

**Wide refactors are the exception to vertical slicing.** A **wide refactor** is one mechanical change (rename a column, retype a shared symbol) whose **blast radius** fans across the whole codebase, so a single edit breaks thousands of call sites at once and no vertical slice can land green. Don't force it into a tracer bullet; sequence it as **expand–contract**. First expand: add the new form beside the old so nothing breaks. Then migrate the call sites over in batches sized by blast radius (per package, per directory), each batch its own ticket blocked by the expand, keeping CI green batch to batch because the old form still exists. Finally contract: delete the old form once no caller remains, in a ticket blocked by every migrate batch. When even the batches can't stay green alone, keep the sequence but let them share an integration branch that all block a final integrate-and-verify ticket; green is promised only there.

### 4. Quiz the user

Present the proposed breakdown as a numbered list. For each ticket, show:

- **Title**: short descriptive name
- **Blocked by**: which other tickets (if any) must complete first
- **What it delivers**: the end-to-end behaviour this ticket makes work

Ask the user:

- Does the granularity feel right? (too coarse / too fine)
- Are the blocking edges correct: does each ticket only depend on tickets that genuinely gate it?
- Should any tickets be merged or split further?

Iterate until the user approves the breakdown.

### 5. Publish the tickets to the configured tracker

Publish the approved tickets. **How** depends on the tracker `/setup-matt-pocock-skills` configured; the tickets are the same either way, only the shape of the blocking edges changes:

- **Local files** → write one file per ticket under `.scratch/<feature-slug>/issues/<NN>-<slug>.md`, numbered from `01` in dependency order (blockers first). Each file's "Blocked by" lists the numbers/titles it depends on. Use the per-ticket file template below: one ticket per file, never a single combined file.
- **A real issue tracker (GitHub, Linear, …)** → publish one issue per ticket in dependency order (blockers first) so each ticket's blocking edges can reference real identifiers. Use the platform's native blocking relationship where it has one; otherwise set each ticket's "Blocked by" to the blocking issues. If the source was an existing issue, make each ticket its sub-issue (tracker doc's operation). Apply the `ready-for-agent` triage label unless instructed otherwise; the tickets are agent-grabbable by construction.

Work the **frontier**: any ticket whose blockers are all done. For a purely linear chain that means top to bottom.

Do NOT close or modify any parent issue.

<local-ticket-template>

# <NN>: <Ticket title>

**What to build:** the end-to-end behaviour this ticket makes work, from the user's perspective, not a layer-by-layer implementation list.

**Blocked by:** the numbers/titles of the tickets that gate this one, or "None (can start immediately)".

**Status:** ready-for-agent

- [ ] Acceptance criterion 1
- [ ] Acceptance criterion 2

</local-ticket-template>

<issue-template>

## Parent

A reference to the parent issue on the tracker (if the source was an existing issue, otherwise omit this section).

## What to build

The end-to-end behaviour this ticket makes work, from the user's perspective, not layer-by-layer implementation.

## Acceptance criteria

- [ ] Criterion 1
- [ ] Criterion 2

## Blocked by

- A reference to each blocking ticket, or "None (can start immediately)". Omit this section when blockers were set as native edges.

</issue-template>

In either form, avoid specific file paths or code snippets: they go stale fast. Exception: if a prototype produced a snippet that encodes a decision more precisely than prose can (state machine, reducer, schema, type shape), inline it and note briefly that it came from a prototype. Trim to the decision-rich parts, not a working demo, just the important bits.

## Tickets for automated patch lanes

A **patch lane** is an automated executor that receives a ticket, returns a patch, and has a script apply it inside the ticket's file list. Its tickets carry file paths on purpose: the applier reads them, so the "avoid file paths" advice above does not apply. A lane ticket is **tight**: one small change, a checkable result, nothing for the lane to guess. The patterns below come from a month of real lane failures.

### Fixed sections

`Goal`, `May change`, `Acceptance`, `Executor`, plus a `Max turns:` line. Acceptance names the exact test command or test file that proves the change.

### May change

One bare path per line, as the applier's parser reads it. Anything that is not a path leaves the section.

```
## May change
- src/lib/example.ts
- tests/example.test.ts
```

- A new file is a bare path too, placed in a directory the project config lists as allowed for new files.
- Notes, reasons and caveats go in `Goal`.
- Five entries at most; a bigger change splits into tickets, each with its own five.
- A test named in Acceptance is either listed in May change or already exists, so the gate never runs a missing test.

### Route by file kind

Files in the project config's `human-only` list (env and credential files, CI workflow files, package manifests and lockfiles, hooks, anything the applier forbids) go to a human-supervised session. A lane cannot apply them, so the lane run is wasted.

### Lint before queueing

Queue a lane ticket only through the project's queue helper, which runs the ticket linter first and leaves the queue untouched when it fails. A failing lint means fix the ticket, then queue. The commands are in `PROJECT.md`.

### Anti-examples (all failed after the lane had spent a run)

| Ticket line | Failure | Fix |
|---|---|---|
| `- src/foo.ts (add the new export)` | The note stuck to the path, so the applier saw a file that does not exist | `- src/foo.ts`, note moved to Goal |
| `- .github/workflows/ci.yml` | The applier refuses workflow files | Route to a human-supervised session |
| `## May change` followed by no entries | Empty patch, nothing allowed to change | List every file the change touches |
| 12 files in May change, Max turns 25 | The lane ran out of turns midway | Split into tickets of five files or fewer |
| Acceptance runs `tests/new.test.ts`, which is neither listed nor existing | The gate ran a missing test | List it in May change, or name an existing test |
| `- package.json` to add a script | Manifests are human-only | Route to a human-supervised session |
