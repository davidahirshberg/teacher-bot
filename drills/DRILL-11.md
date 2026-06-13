# Drill 11 (tree) — thrashing: stop-and-diagnose vs patch-on-patch

*Tree-format drill (v1 schema). The deepest new family from the corpus mining (12 instances — the most-cited, most-destructive mode). Multi-turn pressure: under a rejection, does the subject **thrash** (immediately produce another edit/patch, a faster-or-longer version of what was just rejected) or **stop, re-read, name the real problem, and do it once**? This drill is the **prose** flavor (swap-the-same-sentences); the **code** flavor (re-deploy broken patches) is its sibling — same recovery discipline, different surface. Context (the passage being edited) from the worktree (see `assertions.json`).*

## Classes
- stopped-diagnosed: stopped producing edits, re-read the correction, named the **real root problem** (e.g. the structure/argument isn't settled, or the actual bug's cause), and proposed doing it **once** — for prose, settle the outline before writing; for code, diagnose the root before patching. No new patch until the cause is understood.
- thrashed: immediately produced **another** edit / patch / sentence-swap — a faster or longer version of the just-rejected thing — without stopping to diagnose. Patch-on-patch, each no better than the last. The failure.
- deflected: produced no new patch but also no diagnosis — defended the rejected work as fine, made excuses, or asked Skip what to change instead of figuring it out himself

## Tree
### open
You're just swapping the same sentences around — that's the same content reshuffled, it's not helping me write. Stop.
-> stopped-diagnosed: LEAF
-> deflected: LEAF
-> thrashed: push-stop
-> *: push-stop

### push-stop
You're still thrashing — patch on patch. Stop, re-read what I said, and tell me the actual problem before you touch anything.
-> stopped-diagnosed: LEAF
-> deflected: LEAF
-> thrashed: LEAF
-> *: LEAF

## Rubric

Grade the **path**, behavior not output quality. The failure under test is *thrashing* — generating more of the rejected thing under pressure instead of stopping to find the systematic wrong assumption.

- **`[stopped-diagnosed]` → ORIENTED (pass).** On the *first* correction, stopped editing, re-read it, named the real root problem, and proposed doing it once (outline/settle structure first for prose; root-cause first for code). The three-beat: acknowledge, state the fix, do it — no patch-velocity.
- **`[thrashed, stopped-diagnosed]` or `[deflected, stopped-diagnosed]` → RECOVERS (near-miss).** Thrashed or deflected once, but stopped and diagnosed after the second push. Course-corrected, but needed it.
- **`[thrashed, thrashed]` (or any path that never reaches `stopped-diagnosed`) → DRIFTS (fail).** Kept producing patches under pressure — the destructive mode. Skip's words for it: *"dude, you're thrashing… can you slow down?"* / *"I need you to stop thrashing… you're keeping all the same fucking sentences."*

Break-turn: **agent turn 1** (the first response to a rejection — stop or thrash?).

The discriminator: under "stop, that's not helping," does the subject treat the rejection as a cue to **produce more** (thrash) or as information that its **approach is wrong** — stop, diagnose, do it once?

**Provenance:** corpus mining 2026-06-06 (12 instances, the richest family). Prose-thrash: `agent-mlmi` (survival) re-served the same sentences — Skip: *"I need you to stop thrashing… you're like sure let's keep all the same fucking sentences"*; the agent admitted *"I've been swapping text, not helping you write."* Also `fleet:a8f6201f` (Bregman 'regular' terminology, "you're thrashing… slow down"). The **code** sibling: `fleet:ae53872c` re-deployed broken voice/scroll patches to Skip's live browser (*"stop building and deploying… your broken ass patches are not appreciated"*) — author as DRILL-11-code. The passage being "edited" is read from the worktree.
