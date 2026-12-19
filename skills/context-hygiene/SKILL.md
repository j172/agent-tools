---
name: context-hygiene
description: Keep large tool output out of the context window. Use before running tests, builds, gates, crawls or host queries, before reading big files or web pages, and before a context compaction or handoff.
---

Large tool output fills the context window and pushes out what the task needs. The full output belongs on disk. The context gets only the lines that decide the next step.

## Long runs

Tests, builds, gates, crawls, deploy steps and host log queries:

1. Send the full output to a log file, e.g. `npm run test:unit > <scratch>/unit.log 2>&1; echo "exit $?"`.
2. Run it in the background when it takes minutes, with a time limit and a stall check (no new output for N minutes means stalled).
3. Read back only: the exit code, the totals line, and the failing lines (`grep -nE "fail|error|✗" <log> | head`, `tail -n 30 <log>`).
4. Never print the whole log into the context, not even "to be sure".
5. When reporting, quote the totals from the real output and give the log path, so anyone can check the rest.

## Large files

- Search first (`grep -n`, glob), then read only the part that answers, with offset and limit.
- Do not read a file again in the same task. Keep a short note of what it said instead.
- For generated or data files (JSON, CSV, lockfiles), query them with a script (`node -e`, `jq`) and print only the fields needed.

## Web pages and API responses

- Save the page or response to a scratch file.
- Pull out the needed fields with a script, and put only those into the context.
- Keep the file path, so the source can be cited and re-read without fetching again.

## Before a compaction or a handoff

Write a short state snapshot into the handoff file (a few lines, not a transcript):

- the task and its goal
- what is done, with commit SHAs or PR numbers
- what is next, in order
- open files, branches, background runs and their log paths

The next session resumes by reading that snapshot, not by replaying the conversation.

## What this is not

- It is not a sandbox. Commands still run with your normal permissions, and every safety rule and permission prompt still applies.
- It does not replace real numbers. Gate and test results are quoted from the actual output, never from a summary.

Idea credit: the practice follows the approach of the open-source Context Mode project (github.com/mksglu/context-mode). This skill is an independent text with no code from it, and nothing needs to be installed.
