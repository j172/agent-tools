# Skills inventory: mall vs health (2026-12-17)

Read-only snapshot of `.agents/skills/` at each repo's `origin/main` (line endings normalised). Index has no skills. No skill was moved by this PR.

## Counts

| Group | Skills |
|---|---|
| Shared, identical | 9 |
| Shared, drift | 22 |
| mall only | 6: better-accessibility, gemini-api-dev, implement-spec, park, to-questionnaire, wait-what |
| health only | 28 |

Warroom's earlier figures (37 shared, 31 drifting) came from a stale health checkout and counted both `.agents/` and `.claude/` copies. These counts are from `origin/main` of both repos.

## Drift table (22 skills)

"Changed lines" counts differing lines in files present on both sides (1000 is added per file present on one side only). "Newer" is the last commit date touching the skill folder. Proposal: keep the newer side as canonical, then strip project-specific lines into each project's `PROJECT.md`. The owner decides the rows marked **decide**.

| Skill | What differs | Changed lines | Newer | Proposed keep |
|---|---|---|---|---|
| code-review | SKILL.md | 62 | mall (12-01) | mall |
| codebase-design | SKILL.md, DEEPENING.md, DESIGN-IT-TWICE.md | 56 | mall (12-01) | mall |
| database-migrations-sql-migrations | SKILL.md | 1 | mall (12-05) | mall |
| diagnosing-bugs | SKILL.md, scripts/hitl-loop.template.sh | 71 | mall (12-01) | mall |
| domain-modeling | ADR-FORMAT.md, SKILL.md differ; GLOSSARY-FORMAT.md only mall; CONTEXT-FORMAT.md only health | file set differs | mall (10-02) | **decide**: union of both file sets |
| git-guardrails-claude-code | SKILL.md | 2 | mall (10-02) | mall |
| grill-with-docs | SKILL.md | 2 | mall (10-02) | mall |
| grilling | SKILL.md, agents/openai.yaml | 28 | mall (12-01) | mall |
| handoff | SKILL.md | 4 | mall (12-01) | mall |
| implement | SKILL.md | 6 | mall (12-01) | mall |
| improve-codebase-architecture | SKILL.md, HTML-REPORT.md | 88 | mall (12-01) | mall |
| prototype | SKILL.md; LOGIC.md, UI.md, agents/openai.yaml only mall; PICKER.md only health | file set differs | mall (10-02) | **decide**: union of both file sets |
| research | SKILL.md | 4 | mall (12-01) | mall |
| retro | SKILL.md | 2 | health (12-05) | health |
| setup-matt-pocock-skills | SKILL.md, domain.md, issue-tracker-*.md, triage-labels.md | 143 | mall (12-01) | mall (mostly project paths; move to PROJECT.md) |
| sql-optimization-patterns | SKILL.md | 1 | mall (12-05) | mall |
| tdd | SKILL.md | 20 | mall (12-01) | mall |
| to-spec | SKILL.md | 8 | mall (10-02) | mall |
| to-tickets | SKILL.md | 32 | mall (12-01) | agent-tools PR #2 (already canonical) |
| triage | SKILL.md, AGENT-BRIEF.md, OUT-OF-SCOPE.md | 106 | mall (10-02) | mall |
| wayfinder | SKILL.md | 74 | mall (12-01) | mall |
| wizard | SKILL.md, template.sh, agents/openai.yaml | 151 | mall (12-01) | mall |

## Licence check (do this before any move)

| Group | Evidence found | Proposed destination |
|---|---|---|
| Matt Pocock set (tdd, grilling, grill-with-docs, handoff, diagnosing-bugs, to-spec, triage, wayfinder, improve-codebase-architecture, codebase-design, domain-modeling, prototype, research, implement, setup-matt-pocock-skills, git-guardrails-claude-code, retro, wizard, and similar) | Upstream repo `mattpocock/skills` reports licence MIT. Per-skill origin not yet verified against upstream; local copies carry no licence file | agent-tools (public) with the MIT notice and attribution, after each skill's origin is confirmed |
| fixing-accessibility, github-actions, mysql | Frontmatter says MIT | agent-tools with attribution |
| modern-web-guidance | Frontmatter Apache-2.0 and a LICENSE file | agent-tools with LICENSE and attribution (Apache-2.0 needs the notice kept) |
| api-security-best-practices, sql-optimization-patterns, database-migrations-sql-migrations and other skills marked `source: community` | Provenance not stated; no licence found | Private agent-ops until the upstream source and licence are confirmed |
| Skills with no marker at all (the rest) | No licence evidence | Private agent-ops until confirmed; project-written skills (park, wait-what and similar) can go public once the owner confirms they are original |

Rule applied: no licence evidence means private. Nothing is published on a guess.

## Next steps

1. Owner decides the **decide** rows and confirms the licence destinations.
2. One PR per batch: canonical skills into agent-tools (public) or agent-ops (private), each with a scan for secrets and private paths.
3. A small sync script copies the canonical skills into a repo's skills folder and reports drift.
