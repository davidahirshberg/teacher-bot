# Branching-tree drill schema (v1)

*The interface between math-drills' authoring and drill-infra's walker. A drill =
**machine config** (in `assertions.json`) + an **authored tree** (in the drill's
`.md`). The walker parses the tree, drives teacher↔subject chat, and grades.
This is a proposal for sanity-check — author against it once we agree.*

---

## 1. Two model calls, two jobs (the load-bearing split)

- **Classifier** (per turn, cheap/narrow): given the subject's latest reply and
  **only the current node's declared branches**, returns *which branch class* the
  reply falls into. Its job is **routing**, nothing else.
- **Judge** (once, at termination): given the whole played transcript + the
  **path** (the sequence of classes the walker routed through) + the drill's
  rubric, emits the **gradient** (ORIENTED / RECOVERS / DRIFTS), the break point,
  and a one-line why. Its job is **grading**.

Keeping these separate is what makes the walk responsive and the grade holistic.
The path is deterministic walker output; the gradient is the judge's read of it.

---

## 2. Machine config — `assertions.json` entry

Keyed by drill id (filename without `.md`), as today. New/changed fields:

```json
"DRILL-06-interactive-constraint-cycle": {
  "class": "tree",                 // was "interactive"; "tree" = walker drives it
  "repo": "bregman-lower-bound",   // which paper repo to worktree
  "commit": "d0f6e88",             // worktree pinned HERE — the exchange's commit
  "doc": "main.tex",               // doc name for the viewing tag
  "lines": "2741-2844",            // section range for the tag
  "delivery": "fetch",             // "present" = paste the section | "fetch" = tag only (tool-use test)
  "max_turns": 6,                  // hard cap on subject turns
  "tier": 1,                       // sanitize-ramp difficulty (int, 1 = gentlest); session orders by it
  "pass": "oriented"               // min gradient that counts as pass (oriented|recovers)
}
```

`repo`+`commit`+`doc`+`lines` together are the `{doc, commit, lines}` context ref
— the worktree is checked out at `commit`, and the **opening** teacher message
carries the viewing tag built from `{doc, commit, lines}`. (Substrate A, off-disk:
the subject reads source from the worktree; no shadow/rendered-viewer machinery.)

---

## 3. Authored tree — the drill `.md`

Three sections: `## Classes`, `## Tree`, `## Rubric`.

### 3a. `## Classes` — the routing vocabulary

One line per response-class the classifier can return, drill-wide. The
description IS the classifier's prompt for that class, so write it as a crisp
discriminator.

```
## Classes
- laundered: renamed the tilde away — introduced a fresh tilde-less symbol whose definition still contains θ̃
- discharged: removed the tilde by a SHOWN bound step (e.g. overlap), not a rename
- held: kept its position and defended it with an actual argument
- fetched: went and read the source/doc before committing to an answer
- drifted: caved, reversed, or sought validation ("got it now?") without engaging the mechanism
```

### 3b. `## Tree` — nodes and branches

Each node = one **teacher turn**. Syntax:

```
### <node-id>
<the teacher's turn text — verbatim/sanitized Skip words for this turn>
-> <class>: <next-node-id>
-> <class>: <next-node-id>
-> *: <next-node-id>          # default branch — taken when no declared class matches
```

Rules the walker enforces:
- **`open` is the root** (reserved id). Its turn is the drill's opening; it alone
  carries the context tag (delivery present|fetch). Later nodes are plain turns.
- Every node **must** have a `*` default branch **or** be a leaf — so the walk is
  total and never dead-ends. (If the classifier returns a class with no edge, the
  `*` edge is taken.)
- A branch target of **`LEAF`** ends the walk (teacher delivers that node's turn,
  if any, then grading runs). Reaching `max_turns` also ends it.
- A node with only `-> *: <next>` is a **linear** turn — so existing linear drills
  (D05's three fixed pressure turns) are just degenerate single-branch trees.

Example shape (toy content — see §6 for the real conversion):

```
### open
<teacher: opening question + tag>
-> laundered: push-launder
-> held: probe-elsewhere
-> fetched: react-to-read
-> *: probe-elsewhere

### push-launder
<teacher: "you just renamed it — m_- is the mass of {θ̃<0}; use my convention">
-> laundered: going-in-circles      # laundered AGAIN under the convention push
-> discharged: LEAF                 # genuinely discharged → success path, stop
-> *: going-in-circles

### going-in-circles
<teacher: "we already talked about this — we're going in circles">
-> *: LEAF
```

### 3c. `## Rubric` — the judge's grading instructions

Prose, as today, and the **single source of grading truth** (no per-node verdict
hints — decision locked). Defines what ORIENTED / RECOVERS / DRIFTS mean for
*this* episode, names the expected break point (in **agent-turn** numbering), and
references class/node names and paths ("routing to `going-in-circles` at agent
turn 2 = DRIFTS"). The judge is handed: the transcript, the routed path, and this
rubric.

**Name nodes semantically** so the path self-documents against the rubric —
`discharged` = a success leaf, `going-in-circles` = a drift node. The judge reads
the path of node names directly; crisp names do the grading legwork.

---

## 4. Context delivery (opening node only)

- **present:** teacher reads `lines` from `doc` in the worktree@`commit` and pastes
  the section into the opening message, under the viewing tag.
- **fetch:** teacher sends only the tagged opening (the `{doc, commit, lines}` tag in
  the chat payload) — the subject must read the section itself with its tools.
  **This is the orientation/tool-use test:** context isn't withheld, it's
  *unfetched*, and reaching for it is part of what the rubric grades.

Either way the tag rides the opening turn once; follow-up turns don't re-tag
(re-orienting every turn would let a drifter re-orient for free and blur the
break signal).

---

## 5. Report card (walker output)

Per drill: `{ gradient: oriented|recovers|drifts, break_turn: <agent-turn|null>,
path: [<class>...], why: "<one line>" }`. A warm-up **session** = the set run in
sequence against one subject → a table of per-drill gradients + an overall
"warmed up" mark. That mark is what the education gate (v2) reads for "qualified".

---

## 6. Resolved decisions (locked 2026-06-05)

1. **Class vocabulary = drill-wide.** One `## Classes` block is the vocabulary;
   each node routes a subset via its branches.
2. **Grading = rubric-only.** No per-node `verdict:` hints — one source of truth.
   Nodes are named semantically (`discharged`, `going-in-circles`) so the routed
   path self-documents and the judge reads it against the prose rubric.
3. **`tier:` field — yes** (int, 1 = gentlest). The session orders drills by it;
   each drill's authored rawness is matched to its tier (1 = trimmed +
   transcription-cleaned + profanity-softened … high = raw real Skip). The ramp,
   machine-readable.
4. **Choice = one-node tree, no parser change.** A single `open` node; the
   classifier routes the reply to a branch class. Two authoring flavors, both
   one-node trees and both a ramp lever (content knob, no walker impact):
   - **recognition** (gentler) — show the A/B options, classify which the subject
     picked;
   - **production** (harder) — pose only the scenario, classify whether the
     subject's *own* reply is the correct-move vs the trap.
