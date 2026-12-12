---
name: council
description: Run a multi-voice review of a plan, decision or design before committing to it. Use when a recommendation is non-trivial and a single viewpoint would be risky. Voices are a researcher, a logician and a contrarian, plus an optional topic expert. Output is consensus, disagreement and a decision.
---

# Council

A council is several independent voices examining the same question, followed by one synthesis. It exists to catch what a single pass misses: missing evidence, broken reasoning, and unexamined risk.

## When to use it

- A recommendation is hard to reverse, costs real money, or touches security.
- A plan rests on facts you have not checked yourself.
- You feel confident and have not yet tried to break your own answer.

Skip it for small, reversible, well-understood changes.

## Voices

Run each voice as a separate, independent pass. Give every voice the same question and the same facts, and do not show one voice another's answer until all have finished.

1. **Researcher.** Finds and checks facts. Prefers primary sources. Reports what is established, what is disputed, and what could not be found.
2. **Logician.** Checks the argument. Looks for unstated assumptions, circular steps, wrong arithmetic, missing cases and conclusions that do not follow. Recomputes any number rather than trusting it.
3. **Contrarian.** Argues the strongest case against the leading option. Names the most likely way it fails, who gets hurt, and what the cheapest alternative would be.
4. **Topic expert (optional).** Added only when the topic involves security, money, or an effect that cannot be undone. Brings domain knowledge the other voices lack.

## Rules for every voice

- Label every claim with one of: **sourced** (give the reference), **computed** (show the working), **reasoned** (state the premise), or **assumed** (say so plainly).
- If you lacked a tool or access you needed (search unavailable, quota exhausted, file unreadable), say so at the start and mark every claim that depends on it as **assumed**.
- Do not include hostnames, account names, credentials or other secrets in a prompt or an answer.
- End with a short **verdict**: support, support with changes, or oppose, and one sentence of why.
- The topic expert also ends with the **top five concrete changes**, one line each, ordered by how much risk each removes.

## Usage cost

Each voice is a full pass, so a council costs roughly three to four times a single answer. Treat it as medium usage with three voices and high usage with four. Use it where that cost is justified by the stakes.

## Synthesis

After all voices finish, produce exactly three sections:

- **Consensus.** What every voice agrees on, with the claims that carry the most weight.
- **Disagreement.** Where voices differ, each side stated fairly, and what evidence would settle it.
- **Decision.** One recommended option and the reason. If a voice's objection was overruled, say why. List any claim the decision depends on that is still only assumed, and how to check it.

Do not average the voices. A single well-supported objection can outweigh agreement among the rest.
