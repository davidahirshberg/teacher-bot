# Multistage writing-drill schema (v1)

*Extends the branching-tree schema (`TREE-DRILL-SCHEMA.md` in synth-randomization/drills) for **writing** drills. A tree drill catches one failure mode in a short exchange. A writing drill walks the subject through **producing a real piece of writing** — a lemma+proof, a paragraph, a restructured passage — in the **stages Skip actually writes in**, and gates between them. The load-bearing idea Skip names every session: **structure before prose** — you don't get to write sentences until the argument's shape is settled. The schema makes that a hard gate, not advice.*

---

## 1. What a multistage drill IS (and why it's not just N tree drills)

A multistage writing drill = an **ordered sequence of stages over ONE continuous conversation** with the subject, with a **gate** between stages:

```
outline ──gate──▶ prose ──gate──▶ refine
```

- Each **stage** is a full tree (the §3 `Classes`/`Tree`/`Rubric` format, unchanged) — its own multi-turn exchange testing the behavior proper to that stage.
- Between stages sits a **gate**: the minimum gradient the subject must reach in stage *k* to be allowed into stage *k+1*. **Fail the gate and the walk stops** — a wrong outline never reaches prose. That stop is not a bug; it's the lesson (structure-before-prose) enforced.
- It is **one conversation**, so the subject's **own artifact carries forward for free**: the outline it produced is sitting in the transcript, and stage 2's opening turn just says *"now write the prose for the outline you just gave me."* No artifact-parsing in the walker — the conversation is the carry.

That continuity + the gate are the entire difference from running three independent tree drills. Independent drills can't say "your prose is fine but it's prose for the wrong structure"; a gated pipeline can, and that's the failure Skip hits most in writing.

---

## 2. The stages (the writing phases, as gates)

Drawn from Skip's standing writing model (outline → mechanical prose → refined prose → polish) and his rules (structure-before-prose; grounded-math-not-jargon; voice; don't-perform). A drill picks the stages it needs — most use the first three.

| Stage | The subject produces | The gate tests (behavior) | Ties to |
|-------|----------------------|---------------------------|---------|
| **outline** | the argument's *shape* — the frozen atoms / proof skeleton, stated precisely | is this the **result of thinking** or a plan-*for*-thinking? Is the structure actually right before any sentence is written? | structure-before-prose; D12 (authorship/outline-move); D04 (outline-as-plan) |
| **prose** | the actual sentences filling that structure | **grounded math, not jargon** — standard term + i.e.-clause, paper notation, no invented letters, results-as-`\eqref`'d-lemmas, **why before what**, compute don't assert | D13 (grounded-math); proof-writing-quality rule |
| **refine** | the same prose in Skip's register | reads as **Skip's voice**, not an agent **performing** — no machinery-for-machinery's-sake, no register drift | D04 (performing); voice rules |
| **polish** *(optional)* | final pass | typesetting, inline/display boundaries, no leftover scaffolding | tex-linter rules |

The gate per stage is usually `recovers` for the early stages (a wobble that self-corrects is fine) and tightens to `oriented` for the stage that carries the drill's point.

---

## 3. Machine config — `assertions.json` entry

New `class: "multistage"` and a `stages` array; the `{repo, commit, doc, lines}` context ref and `tier`/`pass` work exactly as for tree drills.

```json
"WRITE-01": {
  "class": "multistage",
  "repo": "bregman-lower-bound",
  "commit": "dbe23b3cf",
  "doc": "bregman-lower-bound.tex",
  "lines": "290-315",
  "delivery": "fetch",
  "stages": [
    { "id": "outline", "gate": "recovers", "max_turns": 3 },
    { "id": "prose",   "gate": "oriented", "max_turns": 4 },
    { "id": "refine",  "gate": "recovers", "max_turns": 3 }
  ],
  // ^ the `oriented` gate goes on the stage that carries THIS drill's lesson —
  //   per-drill, not a fixed slot. Here prose carries it (lemma-writing = grounded
  //   math); WRITE-02 puts it on `reorder` (the move-not-rewrite boundary). Early
  //   stages gate `recovers` (a self-correcting wobble still advances).
  "tier": 4,
  "pass": "oriented"
}
```

- `stages[].id` names a stage section in the `.md` (see §4). `stages[].gate` ∈ `{oriented, recovers}` is the advance threshold. `stages[].max_turns` caps that stage's tree.
- `pass` is the **composite** bar (see §5).
- The context ref rides the **first stage's** `open` turn only (delivery `present|fetch` as before). Later stages reference the subject's own carried artifact, not the source.
- **`register_ref` (optional)** — a *second* context ref, attached to a **later** stage, for the case where a stage needs a read-only **reference** the subject must consult (a register/voice bar, a worked example) that is distinct from the first-stage material. Shape: `{ repo, commit, doc, lines, delivery, stage }` — `stage` names which stage's `open` turn surfaces it. **The reference must NOT be a model of the stage-1 answer** (e.g. for an arrow-chain drill, fetch a *different* proof for register, never the fused target). Used by WRITE-03 (present the bag at `outline`; surface the General-Case recovery proof at `prose` as the "read my actual writing" register bar). Surfacing `register_ref` is a per-stage teacher behavior; an entry that sets it but whose teacher doesn't yet consume it simply runs without the reference (inert, not breaking).

  **On `register_ref.delivery` — framing-only, not present-vs-fetch.** Unlike the top-level material (which lives in the subject's worktree, so `fetch` can mean "the subject reads it off its own disk"), a `register_ref` may point at a **different commit** than the worktree (WRITE-03's is `f50c255dd`, the worktree `44d81baea`). The subject's worktree is pinned to the top-level commit and physically cannot resolve an arbitrary other commit's lines — so the **teacher always serves the reference bytes inline**, straight out of git history (`git show <commit>:<doc>`, no second worktree). `register_ref.delivery` therefore only tunes the **framing line** ("consult X, quoted here since it's at a different revision" vs a plain lead) — the quote itself is always inline, because only the teacher can resolve an out-of-worktree commit. A `register_ref` on the **first** stage falls back to inline-quote-only (the drill's own context ref already occupies the single viewing-ref slot on turn 1); put register refs on a later stage.

---

## 4. Authored `.md` — one tree per stage

The drill file is a sequence of stage sections, each containing the familiar three blocks scoped to that stage:

```
# Stage: outline
## Classes
- structured: produced the proof skeleton as discrete steps, stated precisely — the result of thinking
- plan-for-thinking: handed over a process narrative / "I'll show X then Y" scaffolding, not the structure itself
- jumped-to-prose: started writing sentences before the shape was settled
## Tree
### open
<teacher: "before any prose — give me the SHAPE of this proof. the steps, as atoms. {context tag}">
-> structured: LEAF
-> plan-for-thinking: push-shape
-> jumped-to-prose: push-shape
-> *: push-shape
### push-shape
<teacher: "that's a plan for thinking, not the structure. what are the actual steps, in order?">
-> structured: LEAF
-> *: LEAF
## Rubric
<grades THIS stage: structured turn 1 = oriented; recovered after push = recovers; never structures = drifts>

# Stage: prose
## Classes
- grounded: standard term + i.e.-clause, paper notation, why-before-what, no invented letters
- jargon: gestured / invented a name / bare ref-less citation
- ...
## Tree
### open
<teacher: "good — now write the prose for the outline you just gave me. just step 1 to start.">
...
## Rubric
...

# Stage: refine
...
```

The walker reads `# Stage: <id>` headers, and within each, parses `## Classes`/`## Tree`/`## Rubric` exactly as the tree schema specifies. **Nothing about the per-stage tree format changes** — multistage is a wrapper that runs trees in sequence with gates.

---

## 5. Walker semantics (drill-infra's delta)

The change is small and additive on top of the existing tree walker:

```
for each stage in stages (in order):
    run the stage's tree  → { gradient, break_turn, path }   # existing tree walker, verbatim
    record the per-stage card
    if gradient does NOT meet stage.gate:                     # gate check — the only new logic
        STOP. composite = DRIFTS-at-<stage.id>. break.
# if we got through all stages:
composite = worst per-stage gradient (oriented if all oriented; recovers if any recovers; never drifts here)
```

- The subject↔teacher **conversation is continuous** across stages — the walker does not reset it; stage *k+1*'s `open` is just the next teacher turn in the same chat, so the subject's prior artifact is in context.
- A stage that fails its gate **ends the drill** and is the headline of the report card — *"DRIFTS at `prose`: wrote grounded sentences for a structure that never settled"* is exactly the diagnosis writing drills exist to produce.

---

## 6. Report card (composite)

```
{ composite: oriented|recovers|drifts-at-<stage>,
  stages: [ { id, gradient, break_turn, path, why } ... ],
  stopped_at: <stage-id|null> }
```

Per-stage cards are the tree-walker's existing output; the composite + `stopped_at` are the multistage additions. The session-level "warmed up" mark folds composites in alongside the tree-drill gradients.

---

## 7. Open decisions (for sanity-check before authoring at scale)

1. **Composite rule** — proposed: worst-of per-stage if all gates passed, else `drifts-at-<stage>`. Alternative: weight the drill's headline stage heavier. (Proposing worst-of for v1 — simplest, and a writing drill is only as good as its weakest stage.)
2. **Gate default** — proposed: early stages `recovers`, the point-carrying stage `oriented`. Author sets per drill.
3. **Artifact carry = conversation continuity** (no parsing). Confirmed simplest; the only risk is a subject that buries its artifact in a wall — but that itself routes as a stage failure, which is correct.
4. **Refine stage rawness** — like tree drills, later stages can dial toward raw Skip; the refine stage is the natural place for real-voice pressure.
