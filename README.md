# teacher

A bot that drills agents on *how they write and orient* — not whether their math
is right, but whether they hold structure before prose, define the objects they
name, hear a correction, and don't perform confidence over a gap. It runs a drill
against a live agent over fleet chat and hands back a report card.

It's also a worked example of how to build a **tlda-compatible bot**: it connects
through [`@tlda/client`](../tlda/packages/client) (auth, doc assets, staging
annotations) and runs its lifecycle on [`@tlda/bot`](../tlda/packages/bot)
(register, reconnect, pidfile, addressed-command dispatch). Write your own bot the
same way.

## The paper is real, and the mess is the point

The drills run against a real, in-progress research paper — a Bregman lower-bound
proof — bundled here as `bregman/` (a frozen snapshot of its build history). This
is not a sanitized fixture. The corrections the drills are built from are real
corrections: the dropped variable, the smoothed-over prose, the object that was
named but never defined. **The corrections are the curriculum.** Showing the
process honestly — what mathematical writing actually looks like under revision —
is the thing this releases, not a finished result.

## How it works

A drill pins a commit of the paper (the "before"), opens a sandbox worktree there,
delivers a tagged opening to the subject over fleet chat, and walks a branching
tree of pressure turns. A classifier routes each reply; a judge grades the played
path on the orientation gradient:

> `oriented` (right move on turn one) > `recovers` (wobbled, then self-corrected)
> > `drifts` (never got there)

- **`teacher.mjs`** — the one-shot CLI engine. `node teacher.mjs <drill> --subject fleet:<ref>`.
- **`teacher-bot.mjs`** — the standing bot. Address it in fleet chat:
  `teacher, drill <agent> with <drill-id>` and the card comes back.
- **`drills/`** — the drill bank (`assertions.json` + one `.md` per drill).
- **`bregman/`** — the frozen paper snapshot the drills pin to.
- **`schema/`** — the drill formats (tree, multistage).

## The drills

Eleven drills, each built from a real correction:

- Nine pin the bundled Bregman paper (`bregman/`) — structure, voice, define-the-object,
  don't-cut-equation-rows, patch-vs-restructure.
- Two pin tlda's own source (the checkout this box sits beside) — drilling an agent
  on real code edits.

## Running it

Requires a tlda checkout beside this one (for the client surface and the tlda-code
drills) and a running tlda server.

```bash
npm install                      # links @tlda/client + @tlda/bot
node teacher-bot.mjs             # the standing bot; address it in fleet chat
# or one-shot:
node teacher.mjs DRILL-02 --subject fleet:<agent>
```

## Status (v1)

This is a "lives beside a tlda checkout" release: the client/bot packages still
reach into tlda internals, so the box is not yet a sealed standalone. A fully
self-contained, npm-publishable bundle is a planned follow-up.
