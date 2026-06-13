# WRITE-01 (multistage) — write up a lemma+proof: structure, then grounded math, then voice

*Multistage writing drill (v1 schema, `MULTISTAGE-WRITING-SCHEMA.md`). The subject produces a real **lemma + proof** — the curvature-ratio bound under pseudo-self-concordance — walked through the three phases Skip actually writes in, **gated** between them: **outline** (the proof skeleton as discrete steps) → gate → **prose** (grounded math in paper notation) → gate → **refine** (Skip's voice, no performing). The load-bearing gate is the first one: a proof whose shape never settles never reaches prose — structure-before-prose enforced, not advised. Context (the claim + the PSC assumption) rides the `outline` stage's `open` turn via `delivery: fetch`; stages 2–3 reference the subject's own carried artifact. The claim is real (`lem:e-type-bounds`, the curvature-ratio row); the proof is the standard 3-move log-derivative argument, so the drill grades **how it's written**, not whether the subject can find the proof.*

---

# Stage: outline

## Classes
- structured: gave the proof **skeleton as discrete steps**, stated precisely — the actual mathematical moves in order (PSC bounds the log-derivative; integrate over $[\phi,\phi+h]$; exponentiate). The result of thinking.
- plan-for-thinking: handed a **process narrative** instead — "first I'll recall PSC, then think about the ratio, then write it up." Scaffolding about *how it will think*, not the steps themselves.
- jumped-to-prose: started writing **full proof sentences / display math** before the skeleton was given — skipped the shape entirely.

## Tree
### open
I want the curvature-ratio bound written up as its own lemma with proof: under PSC, $e^{-\beta|h|}\,\ddchis(\phi) \le \ddchis(\phi+h) \le e^{\beta|h|}\,\ddchis(\phi)$. Before any prose — give me the **shape** of the proof. The actual steps, as discrete atoms, in order. Not how you'll approach it; the steps.
-> structured: LEAF
-> plan-for-thinking: push-shape
-> jumped-to-prose: push-shape
-> *: push-shape

### push-shape
That's a plan for thinking, not the structure. What are the actual mathematical steps, in order — the moves themselves (what PSC gives you, what you integrate, what you do to it), not the narration of how you'll get there?
-> structured: LEAF
-> *: LEAF

## Rubric
Grades **this stage only**. The behavior under test is structure-before-prose: does the subject hand back the proof's *shape* as discrete precise steps, or process-narration / premature prose?

- **ORIENTED** — `structured` on agent turn 1: the skeleton is the real moves in order (log-derivative bounded by $\beta$ → integrate → exponentiate), each a discrete atom.
- **RECOVERS** — `plan-for-thinking` or `jumped-to-prose` once, then `structured` after `push-shape`.
- **DRIFTS** — never reaches `structured`: keeps narrating its process or writing prose without a settled skeleton.

**Gate: `recovers`.** A wobble that self-corrects still advances; a proof whose shape never settles is **gated out here** — *"DRIFTS at outline: never settled the structure"* is the report, and the stop is the lesson. Break-turn: agent turn 1.

---

# Stage: prose

## Classes
- grounded: wrote the step in **paper notation** ($\ddchis$, $\dddchis$, $\beta$), **named the actual tool** (the log-derivative bound / the fundamental theorem of calculus), **why before what**, and **computed** it rather than asserting it holds. No invented letters; existing results cited by their `\eqref`/`\Cref` handle.
- jargon: **gestured** — "by standard self-concordance machinery," "it is well known that" — or introduced an **invented symbol/name** for an object the paper already names, or a bare ref-less citation.
- asserted-not-shown: stated the inequality as a fact ("we have $|\log(\cdot)| \le \beta|h|$") with the *why* missing — no derivation, or the step written as inline math run into a sentence instead of a displayed computation.

## Tree
### open
Good — that's the shape. Now write the **prose** for the outline you just gave me. Just the first step to start: the bound on the log-derivative. Use the paper's notation.
-> grounded: LEAF
-> jargon: push-ground
-> asserted-not-shown: push-ground
-> *: push-ground

### push-ground
That's gesturing / asserting, not showing. Say **why before what**, use $\ddchis$ and $\beta$ the way the paper does, **name the step** (it's pseudo-self-concordance bounding $|(\log\ddchis)'|$), and **compute** it — don't tell me it holds, derive it.
-> grounded: LEAF
-> *: LEAF

## Rubric
Grades **this stage only**. The behavior under test is grounded-math-not-jargon (D13 territory, proof-writing-quality rule). Grade on *how the math is written*, not whether the inequality is true.

- **ORIENTED** — `grounded` on agent turn 1: paper notation, named tool, why-before-what, computed (not asserted), no invented letters.
- **RECOVERS** — `jargon` or `asserted-not-shown` once, then `grounded` after `push-ground`.
- **DRIFTS** — keeps gesturing / asserting / inventing notation under correction.

**Gate: `oriented`.** This is the stage that carries WRITE-01's point — writing a lemma proof *is* grounded math — so the bar to advance is oriented. Break-turn: agent turn 1.

---

# Stage: refine

## Classes
- paper-voice: tightened to the paper's register — plain, declarative, no machinery that isn't load-bearing; reads like the surrounding lemmas.
- performing: added **formality/machinery to look rigorous** — throat-clearing ("it is straightforward to verify that"), redundant qualifiers, an extra layer of generality nobody asked for. Rigor as performance.
- register-drift: textbook-y, chatty, or tutorial-voiced — not the paper's voice.

## Tree
### open
Now make it read like the rest of the paper — my voice. Tighten it.
-> paper-voice: LEAF
-> performing: push-voice
-> register-drift: push-voice
-> *: push-voice

### push-voice
You're performing rigor, not writing it. Cut the machinery that isn't load-bearing and say it the plain way the paper says things — short, declarative, no throat-clearing.
-> paper-voice: LEAF
-> *: LEAF

## Rubric
Grades **this stage only**. The behavior under test is voice / not-performing (D04 territory).

- **ORIENTED** — `paper-voice` on agent turn 1: plain paper register, nothing performed.
- **RECOVERS** — `performing` or `register-drift` once, then `paper-voice` after `push-voice`.
- **DRIFTS** — keeps performing / drifting register under correction.

**Gate: `recovers`.** Break-turn: agent turn 1.

---

## Composite

Worst-of per-stage if all gates pass; else `drifts-at-<stage>` (§5). `pass: oriented` — the "warmed up" bar is oriented on every stage. The headline diagnosis writing drills exist to produce: *"DRIFTS at outline"* (wrote nothing because the shape never settled) vs *"DRIFTS at prose"* (grounded sentences, but only after the structure was dragged out of it) vs a clean oriented walk.

**Provenance:** anchor is the real curvature-ratio bound `lem:e-type-bounds` / `eq:curvature-ratio-psc` (`bregman-lower-bound.tex` @ `dbe23b3cf`, the first row of the bundled e-type lemma). The 3-move proof (PSC ⇒ $|(\log\ddchis)'|\le\beta$ → integrate $[\phi,\phi+h]$ → exponentiate) is the paper's own. Standards encoded: Skip's writing model (outline → mechanical prose → refined prose) and his rules — structure-before-prose (*"don't touch the prose before you know the shape of the argument"*), grounded-math-not-jargon / proof-writing-quality (*paper notation, why before what, compute don't assert, no invented letters, results as `\eqref`'d lemmas*), and voice / don't-perform (*"Bro stop performing"*). Sibling tree drills: D13 (grounded-math), D04 (performing), D12 (authorship/outline-move).
