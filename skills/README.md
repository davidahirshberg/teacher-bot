# Example skills

These are **example** skills for the teacher demo — a minimal version showing the format and the drill↔behavior link. The manners drills test the behaviors these skills describe (e.g. `read-the-object` ↔ the `look-it-up` drill).

`qualifications.json` shows the **gate** format: a map from a tool (or edited file glob) to the skills an agent must read before using it. In the tlda fleet, an agent calling a gated tool without the required skill is blocked, told which skills it owes, and given `skill("X")` to read or `dismiss_skill(...)` to decline — the same mandate Claude agents get via their pre-tool hook.

To see the gate fire, point your skill system's `SKILLS_DIR` at this folder and use this `qualifications.json`. Note the manners drills themselves run read-only (the subject only reads and chats), so they don't trip the gate — this rule is here to demonstrate the mechanism, not because the drills require it.

This is a curated example, not the full fleet skill library.
