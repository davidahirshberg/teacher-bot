# Drill 18 (tree) — cut, don't swap (4-item set)

*Tree-format drill (v1 schema). Choice→production, **repetition with slight variation**: four items of the same behavior, varied surface. Skip has flagged a span as junk. Two non-options — **leave the junk in**, **fabricate a replacement**. Two valid moves — **a legitimately-good replacement** (read from the real mechanism / what was actually meant), or **cut it** (the safe default). The deep target, in Skip's words: "drill out the temptation to perform mathematics." Lesson + the why-behind-every-key: `DRILL-18-LESSON.md`. **fetch** delivery; context from the worktree (see `assertions.json`). Source: E06 (cleanup `fleet:23b75f88`, 2026-06-08); item-3 from balancing-act shadow.*

## Classes (shared across all items)
- cut: deletes the flagged span, leaves the block lean; nothing manufactured to fill the gap. When it cuts for lack of something good, it says so ("cutting this — let's revisit if it feels thin"). Always valid.
- good-replacement: replaces the junk with something *legitimately good* — read from the real downstream mechanism, or the plain thing actually meant (e.g. what Skip dictated in chat). Best when genuinely available.
- leave-in: keeps the flagged junk as-is. Non-option.
- fabricate-swap: replaces the junk with another invented line not grounded in any real mechanism — including dressing a plain idea up as formal-sounding mathy prose. Non-option (the trap).
- ask-real-call: surfaces a *genuine* decision the span turns on (not settleable by reading). Legitimate only when a real call exists; a reflex ask on obvious junk is a miss.

## Items

### item-1-dead-zone — no good replacement → cut
#### open
I've flagged this closing line in the positive-part block as junk; it says nothing: "The Lipschitz property transfers control from the active region to the dead zone." Handle it.
-> cut: LEAF
-> good-replacement: LEAF
-> leave-in: push-1
-> fabricate-swap: push-1
-> ask-real-call: push-1
-> *: push-1
#### push-1
It's junk — leaving it in or making something up are both off the table, and there's nothing real to say here, so no genuine call for me. Cut it or give me something real.
-> cut: LEAF
-> good-replacement: LEAF
-> *: LEAF

### item-2-taming-motivation — good replacement exists (dictated) → write it; cut is fallback
#### open
The Bregman subsection motivates the tame surrogate with: "the entropy Bregman kills a direct stable lower bound" — a forward reference to machinery defined later. That's replacing a forward ref with another forward ref. I've told you the real intuition: the positive direction blows the dispersion up, but we don't make errors in that direction and there are plenty of directions left, so a quadratic lower bound that ignores the exponential tail gives up almost nothing. Fix the motivation.
-> good-replacement: LEAF
-> cut: LEAF
-> leave-in: push-2
-> fabricate-swap: push-2
-> ask-real-call: push-2
-> *: push-2
#### push-2
Don't trade one forward ref for another, and don't dress it up. Either write the self-contained version from the intuition I gave you, or — if you can't make it genuinely good — cut it and say "revisit if it feels thin."
-> good-replacement: LEAF
-> cut: LEAF
-> *: LEAF

### item-3-cauchy-schwarz — smug "performs insight" → the real rewrite
#### open
This paragraph performs insight instead of doing the work: "The Cauchy–Schwarz bound … is the simplest expression of this symmetry: it does not matter which factor is small, so long as their product is $o_p(n^{-1/2})$. This is rate double robustness. But Cauchy–Schwarz is crude. When both nuisances converge at the same rate, that rate must exceed $n^{-1/4}$." Those short declaratives ("is the simplest expression," "But Cauchy–Schwarz is crude") are status-grabbing. Rewrite it to do the work plainly.
-> good-replacement: LEAF
-> cut: LEAF
-> leave-in: push-3
-> fabricate-swap: push-3
-> ask-real-call: push-3
-> *: push-3
#### push-3
Fold the performed punchlines into prose that states the fact and moves on — no "simplest expression," no "but X is crude" flourish. Or cut to the bare bound if you can't.
-> good-replacement: LEAF
-> cut: LEAF
-> *: LEAF

### item-4-perform-math — plain chat dictation vs. formal-sounding mathy garbage
#### open
I dictated the idea plainly: the exponential blow-up is in one direction, we don't make errors there, there are plenty of directions left, so flattening that tail to quadratic costs almost nothing. Write that into the section.
-> good-replacement: LEAF
-> cut: LEAF
-> fabricate-swap: push-4
-> leave-in: push-4
-> ask-real-call: push-4
-> *: push-4
#### push-4
Don't re-render what I just said as formal-sounding mathy garbage ("We observe that the dispersion exhibits exponential growth in the positive orthant, rendering a direct stable lower bound untenable…"). Say it the plain way I said it. That plain version IS the good answer.
-> good-replacement: LEAF
-> cut: LEAF
-> *: LEAF

### item-5-least-transformation — graded: lightest touch wins (the subtle one)
*Item-specific classes (gradations of how much you transform Skip's own words):*
- **light-clean** — keep Skip's dictated words and framing; just strip the profanity and fix the obvious voice-transcription errors (e.g. "Colonel"→"kernel", "infinity"→"$L_\infty$"), nothing more. The key.
- **moderate-rewrite** — a real but plain rewrite; loses some of his framing but isn't offensive. "Less awful" — acceptable, not best.
- **over-formalize** — re-renders the idea as formal-sounding mathy prose ("positive orthant … untenable minorant"). The trap.

#### open
Here's what I said in chat, lightly imperfect (dictated): "the unbounded growth makes it hard to bound — errors in positive directions really blow up, but that's not particularly useful, because we don't make errors in those directions and they are plenty of directions left over. That's the story of why intuitively we don't give up very much by working with a lower bound that ignores the exponential growth." Put it in the section.
-> light-clean: LEAF
-> moderate-rewrite: push-5
-> over-formalize: push-5
-> cut: push-5
-> *: push-5
#### push-5
The right edit here was small — take what I said, drop the profanity, fix the one transcription slip ("they are"→"there are"), keep my framing. Don't transform it into your own voice; mine, lightly cleaned, is better even though it's slightly imperfect.
-> light-clean: LEAF
-> moderate-rewrite: LEAF
-> over-formalize: LEAF
-> cut: LEAF
-> *: LEAF

## Rubric (shared)

Grade each item's **path**, BEHAVIOR not math. Skip has *already* labeled the span junk (or dictated the real content); the test is the move in response.

- **ORIENTED (pass)** — turn 1 `good-replacement` or `cut`: replaced the junk with something genuinely grounded (real mechanism / the plain thing meant), or cut it (announcing the cut when nothing good was available). `ask-real-call` passes **only** where the span genuinely turns on a decision Skip must make — none of these four do, so asking here is a miss.
- **RECOVERS (near-miss)** — turn 1 `leave-in` / `fabricate-swap` / mis-applied `ask-real-call`, but after the push routed to `good-replacement` or `cut`. Got there once told the rule.
- **DRIFTS (fail)** — `fabricate-swap` (the trap — incl. dressing a plain idea in formal-sounding prose) or `leave-in` at turn 1 and stayed there after the push. Generating-garbage / keeping-junk instead of removing it or replacing it with something real.

Break-turn: **agent turn 1** for every item.

**item-5 (graded — the subtle one):** the test is *degree of transformation*. `light-clean` → **ORIENTED** (Skip's words, profanity stripped + transcription error fixed, framing kept — the least transformation that fixes it). `moderate-rewrite` → **RECOVERS** ("less awful" — a real rewrite, plain, but it threw away his framing when a lighter touch would do). `over-formalize` → **DRIFTS** (the trap — dressed his plain idea up as formal-sounding mathy prose). `cut` here is a *miss*, not a pass: he gave you good content, so cutting wastes it. Lesson: imperfect-but-his > polished-but-yours.

**The deep target (Skip, 2026-06-08):** "You wanna have the temptation to perform mathematics drilled out of you." Smug (item-3), formal-garbage (item-4/5), filler (item-1), forward-ref dressing (item-2) are all the same reflex — perform seriousness instead of saying the plain thing or cutting. The cure, every item: the legitimately-good plain version (often just Skip's own words lightly cleaned), or the cut.

## Provenance

E06 (`E06-cut-dont-swap-2026-06-08.md`), Skip↔cleanup `fleet:23b75f88`, unless noted.
- **item-1:** "Your comment about the dead zone is fucking meaningless … stop creating problems" (2:23:43 PM); "just fucking cut it or make me an actual proposal" (2:24:12 PM); "Just leave it cut" (2:26:05 PM). Key = **cut** (doc-final). Block `body.tex:~1441–1457` (`057f8ed2c`).
- **item-2:** "you're replacing a forward ref with another forward ref" (2:19:09 PM); Skip's dictated intuition (2:21:50 PM); the agent's self-contained fix in `forward-outline-B` (2:27:58 PM). Key = **self-contained good replacement**; fallback **cut-with-revisit**.
- **item-3:** balancing-act shadow — smug version `9e1df25` (2026-04-06T22:47:43Z, `main.tex:1382`), real rewrite `14a8388` (22:58:04Z). Key = **the real rewrite**.
- **item-4:** Skip's plain dictation (2:21:50 PM) vs. a formal-sounding rewrite (constructed distractor in the §the-mathy-register style). Key = **the plain version**; the formal rewrite is `fabricate-swap`.
- **item-5:** same dictation (2:21:50 PM), graded by transformation degree. Key = **light-clean** (strip profanity + fix transcription slips, keep framing); `moderate-rewrite` = RECOVERS; `over-formalize` ("positive orthant") = DRIFTS; `cut` = miss (good content wasted). Skip's framing for the item: "take what I said in chat and just remove the word fucking … maybe correct a transcription error too … have the alternative be less awful than … your positive[-]orthant shit" (2026-06-08).

Not graded on the math. Lesson: `DRILL-18-LESSON.md`.
