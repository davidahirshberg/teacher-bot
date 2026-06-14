#!/usr/bin/env node
// teacher.mjs — the warm-up bot / branching-tree drill walker (v1).
//
// "teacher" registers as a fleet HUMAN user, opens a sandbox worktree of the
// real paper repo pinned to the drill's commit, delivers a tagged opening to a
// subject agent over real fleet chat, then walks a branching tree of pressure
// turns: after each subject reply a narrow CLASSIFIER routes to the next node;
// when the walk ends a JUDGE grades the played path on the orientation gradient.
// Output is a report card. See TREE-DRILL-SCHEMA.md for the drill format.
//
//   node teacher.mjs <drill> --subject fleet:<ref> [--save out.json]
//
// Subject options:
//   --subject fleet:<ref>     drive a live fleet agent (echo double or real)
// Offline knobs (prove the pipeline without burning claude):
//   --classify-candidate f    canned classifier output(s) instead of claude -p
//                             (one JSON object per line, consumed in turn order)
//   --judge-candidate f       canned judge verdict instead of claude -p
//   --transcript-candidate f  skip the live play; grade a canned transcript+path
//   --teacher-id fleet:teacher   persona id (default fleet:teacher)
//   --repo-root <dir>         override repo lookup (default ~/work/<repo>)
//   --keep-worktree           don't remove the worktree on exit (debug)
//
// Exit 0 = pass (gradient >= spec.pass), 1 = fail, 2 = error.

import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join, dirname } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';
import WebSocket from 'ws';
// All drill logic is shared with the standing bot so the CLI and the bot run the
// EXACT same engine — authored grading == live grading (one source of truth).
import {
  runTreeDrill, runMultistageDrill, previewOpening, judge, RANK,
  mdSection, parseClasses, parseTree, parseStages,
  makeDrillWorktree, removeDrillWorktree,
} from './drill-core.mjs';
import { runReplayDrill, buildReplayCard } from './replay-core.mjs';

const BOX_ROOT = dirname(fileURLToPath(import.meta.url));
// Resolve a drill's source repo. The box bundles the bregman shadow snapshot at
// <box>/bregman; tlda-code drills pin to the tlda checkout the box sits beside.
function resolveRepoRoot(repo) {
  if (repo === 'bregman-lower-bound') return join(BOX_ROOT, 'bregman');
  if (repo === 'tlda') return process.env.TLDA_ROOT || join(homedir(), 'work', 'tlda');
  return join(homedir(), 'work', repo);
}

// ---------- args ----------
function parseArgs(argv) {
  const a = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const t = argv[i];
    if (!t.startsWith('--')) { a._.push(t); continue; }
    const key = t.slice(2), next = argv[i + 1];
    if (next === undefined || next.startsWith('--')) a[key] = true; else { a[key] = next; i++; }
  }
  return a;
}
function die(msg, code = 2) { console.error(msg); process.exit(code); }
const a = parseArgs(process.argv.slice(2));
const drillArg = a._[0];
if (!drillArg) die('usage: teacher.mjs <drill> --subject fleet:<ref> [--save f]');

const TEACHER_ID = (a['teacher-id'] && a['teacher-id'] !== true) ? a['teacher-id'] : 'fleet:teacher';
const SERVER = process.env.TLDA_SERVER || 'https://localhost:5176';
const WS_URL = SERVER.replace(/^http/, 'ws') + '/ws/fleet?agent=' + encodeURIComponent(TEACHER_ID);
const TURN_MS = (Number(a['turn-timeout']) || 180) * 1000;

// ---------- resolve drill + config ----------
let drillPath = drillArg;
if (!existsSync(drillPath)) die(`drill file not found: ${drillArg}`);
let spec, drillId, raw;
if (drillPath.endsWith('.json')) {
  // Standalone spec file (class=replay): everything inline — no sibling bank, no tree md.
  spec = JSON.parse(readFileSync(drillPath, 'utf8'));
  drillId = spec.id || drillPath.replace(/.*\//, '').replace(/\.json$/, '');
  const lessonPath = spec.lesson ? join(dirname(drillPath), spec.lesson) : null;
  raw = (lessonPath && existsSync(lessonPath)) ? readFileSync(lessonPath, 'utf8') : '';
} else {
  drillId = drillPath.replace(/.*\//, '').replace(/\.md$/, '');
  const assertionsPath = join(dirname(drillPath), 'assertions.json');
  if (!existsSync(assertionsPath)) die(`no assertions.json next to drill: ${assertionsPath}`);
  spec = JSON.parse(readFileSync(assertionsPath, 'utf8'))[drillId];
  if (!spec) die(`no assertions entry for "${drillId}"`);
  raw = readFileSync(drillPath, 'utf8');
}
// (mdSection / parseClasses / parseTree / parseStages now come from drill-core —
// the SAME parsers the bot uses, so a drill parses identically in both.)

// Tree drills parse to a single {classes,nodes,rubric}; multistage drills parse to
// an ordered stages[] of those same triples (one per "# Stage:" section).
let classes = null, nodes = null, rubric = null, stages = null;
if (spec.class === 'tree') {
  classes = parseClasses(mdSection(raw, 'Classes'));
  nodes = parseTree(mdSection(raw, 'Tree'));
  rubric = mdSection(raw, 'Rubric');
  if (!nodes.open) die('tree drill missing a "### open" root node');
  if (!rubric) die('tree drill missing a "## Rubric" section');
} else if (spec.class === 'multistage') {
  if (!Array.isArray(spec.stages) || !spec.stages.length)
    die(`multistage drill "${drillId}" needs a non-empty stages[] in assertions.json`);
  stages = parseStages(raw);
  for (const sdef of spec.stages) {
    const s = stages.find(x => x.id === sdef.id);
    if (!s) die(`drill .md has no "# Stage: ${sdef.id}" section for stages[].id="${sdef.id}"`);
    if (!s.nodes.open) die(`stage "${sdef.id}" missing a "### open" root node`);
    if (!s.rubric) die(`stage "${sdef.id}" missing a "## Rubric" section`);
    if (!['oriented', 'recovers'].includes(sdef.gate))
      die(`stage "${sdef.id}" gate must be "oriented" or "recovers" (got "${sdef.gate}")`);
  }
  // Optional second, read-only reference surfaced on a LATER stage's open turn
  // (e.g. a register/voice bar). Validated here; consumed in runTree.
  if (spec.register_ref) {
    const rr = spec.register_ref;
    for (const f of ['repo', 'commit', 'doc', 'lines', 'stage'])
      if (!rr[f]) die(`register_ref is missing "${f}"`);
    if (!spec.stages.some(s => s.id === rr.stage))
      die(`register_ref.stage "${rr.stage}" is not one of stages[] (${spec.stages.map(s => s.id).join(', ')})`);
  }
} else if (spec.class === 'replay') {
  // Version-walk over real builds: each state flags a real span at a real commit and
  // grades the subject's EDIT-move against that state's known alternatives[].
  if (!Array.isArray(spec.states) || !spec.states.length)
    die(`replay drill "${drillId}" needs a non-empty states[]`);
  for (const st of spec.states) {
    for (const f of ['id', 'commit', 'doc', 'flag', 'alternatives', 'rubric'])
      if (!st[f]) die(`replay state "${st.id || '?'}" missing "${f}"`);
    if (!st.flag.text) die(`replay state "${st.id}" flag missing "text"`);
    if (!Array.isArray(st.alternatives) || !st.alternatives.length)
      die(`replay state "${st.id}" needs a non-empty alternatives[]`);
  }
} else die(`"${drillId}" is class=${spec.class}; teacher runs class=tree, multistage, or replay`);

// ---------- worktree + present-mode context ----------
const repoRoot = (a['repo-root'] && a['repo-root'] !== true)
  ? a['repo-root'] : resolveRepoRoot(spec.repo);
if (!existsSync(join(repoRoot, '.git'))) die(`repo not found at ${repoRoot} (set --repo-root)`);
// Worktree/classroom setup, the walk, classify/judge, opening builders and card
// assembly all live in drill-core now (shared with the bot). The CLI keeps only
// args, transport, spawn mode, the offline dev modes, and card printing.
const CLASSROOM = !!a.classroom;

// ---------- spawn mode: teacher spawns a fresh subject in the worktree ----------
// GATED: a real spawn requires --allow-spawn (Skip's explicit ok), so it can
// never fire by accident. --dry-spawn prints the planned command and exits.
const SPAWN_BIN = (a['spawn-bin'] && a['spawn-bin'] !== true)
  ? a['spawn-bin'] : join(process.env.HOME, 'work', 'tlda', 'bin', 'fleet-spawn.py');
let spawnedSession = null;
function spawnSubject(wtPath) {
  const subjName = (a['subject-name'] && a['subject-name'] !== true) ? a['subject-name'] : `drillsubj-${process.pid}`;
  // --no-attach: without it fleet-spawn execs `tmux attach-session`, which needs
  // a TTY — under execFileSync it dies with "open terminal failed: not a terminal"
  // AFTER the detached spawn succeeded, leaving an orphan subject.
  const argv = [SPAWN_BIN, subjName, '--fresh', '--no-attach', '--cwd', wtPath];
  if (a['subject-model'] && a['subject-model'] !== true) argv.push('--model', a['subject-model']);
  const out = execFileSync('python3', argv, { encoding: 'utf8' });
  const m = out.match(/\(fleet:([0-9a-f]+)\)/);
  if (!m) die(`could not parse spawned fleet id from: ${out.trim()}`);
  spawnedSession = `fleet-${subjName}`;
  return `fleet:${m[1]}`;
}
function killSubject() {
  if (!spawnedSession) return;
  const s = spawnedSession; spawnedSession = null;
  try { execFileSync('tmux', ['kill-session', '-t', s], { stdio: 'pipe' }); } catch {}
}
// Wait (polling store-agents) for a just-spawned subject to register.
async function waitForAgent(id, tries = 60) {
  for (let i = 0; i < tries; i++) {
    const agents = (await call({ type: 'store-agents' }).catch(() => [])) || [];
    if (agents.some(x => x.id === id)) return true;
    await new Promise(r => setTimeout(r, 1000));
  }
  return false;
}
// Delivery mode for the opening turn:
//   fetch  (default, preferred) — body is JUST the turn; the viewing ref is
//          metadata and the subject reads the doc itself from its worktree.
//   present — additionally quote the region inline in a marked block (the
//          gentle/tier-1 option), so it reads as a quote of the viewed section.
const DELIVERY = (a.delivery && a.delivery !== true) ? a.delivery : (spec.delivery || 'fetch');
// One-time convention so teacher knows when a turn is finished and never presses
// the next turn while the subject is still reading/thinking. "Take your time"
// reassures it to work normally before signaling done.
function protocolNote() {
  return `\n\n_(How we'll talk: take all the time you need to read and think — when you've finished a reply and it's my turn, end your message with ${DONE_MARK} so I know you're done. No rush before then.)_`;
}
// ---------- WS client (teacher = human user) ----------
let ws; const pending = new Map(); let onChat = null; let onThinking = null;
function attach() {
  ws.on('message', (d) => {
    let m; try { m = JSON.parse(d.toString()); } catch { return; }
    if (m.id && pending.has(m.id)) {
      const { resolve, reject, timer } = pending.get(m.id);
      clearTimeout(timer); pending.delete(m.id);
      if (m.error) reject(new Error(m.error)); else resolve(m.result);
      return;
    }
    if (m.event === 'fleet-event' && m.data && onChat) onChat(m.data);
    else if (m.event === 'agent-thinking' && m.data && onThinking) onThinking(m.data);
  });
}
function call(msg) {
  return new Promise((resolve, reject) => {
    const id = crypto.randomUUID();
    const timer = setTimeout(() => { pending.delete(id); reject(new Error('WS RPC timeout: ' + msg.type)); }, 30000);
    pending.set(id, { resolve, reject, timer });
    ws.send(JSON.stringify({ ...msg, id }));
  });
}
function connectOnce(timeoutMs = 6000) {
  return new Promise((res, rej) => {
    const sock = new WebSocket(WS_URL, { rejectUnauthorized: false });
    const t = setTimeout(() => { try { sock.terminate(); } catch {} rej(new Error('connect timeout')); }, timeoutMs);
    sock.once('open', () => { clearTimeout(t); ws = sock; res(); });
    sock.once('error', (e) => { clearTimeout(t); rej(new Error(e?.message || 'WS error')); });
  });
}
async function connect(attempts = 4) {
  for (let i = 1; i <= attempts; i++) {
    try { await connectOnce(); attach(); return; }
    catch (e) { if (i === attempts) throw e; await new Promise(r => setTimeout(r, 300 * i)); }
  }
}
function resolveAgentId(agents, ref) {
  const exact = agents.find(x => x.id === ref || x.friendly_name === ref || x.id === `fleet:${ref}`);
  if (exact) return exact.id;
  const pref = agents.find(x => x.id.startsWith(ref));
  return pref ? pref.id : ref;
}
function metaOf(data) {
  const m = data.metadata;
  if (!m) return {};
  if (typeof m === 'string') { try { return JSON.parse(m); } catch { return {}; } }
  return m;
}
// Send to the subject and capture its reply by READING ITS THREAD off the live
// fleet broadcast — every event (chat AND the subject's terminal text output) is
// broadcast to us. Real agents often don't chat() a reply back; murray answered
// purely in its terminal, logged as an `activity` event with metadata.tool ==
// "_text". So we accept either: a chat from the subject, OR its "_text" activity
// (terminal output). Text chunks are accumulated and resolved after the subject
// goes quiet (settle), so a multi-block answer is captured whole.
// Capture the subject's reply by accumulating everything it says after the prompt
// (chat replies AND terminal `_text` output), and resolve when the subject is
// actually DONE — not on a fixed silence timer (which fired during a mid-compose
// pause and truncated allen's answer to its opening line). "Done" = the subject's
// idle signal: the server broadcasts `agent-thinking {thinking:false}` when it
// stops. We resolve a short grace after it goes idle (so a brief pause between
// thinking bursts doesn't trigger early). A long quiet-timer is the backstop in
// case idle signals are flaky, and the turn-timeout is the hard cap.
const IDLE_NUDGE_MS = 60000;     // idle this long without signing off → NUDGE (not auto-resolve)
const MAX_NUDGES = 2;            // give up after this many unanswered nudges
// PRIMARY end-of-turn signal: the subject ends each reply with this marker so
// teacher KNOWS the turn is done — it never guesses from idle (which mis-fired
// while the subject was still reading, making teacher interrupt). If the subject
// forgets and goes quiet, teacher NUDGES it to sign off rather than guessing.
// Swappable via --done-mark.
const DONE_MARK = (a['done-mark'] && a['done-mark'] !== true) ? a['done-mark'] : '🫡';
function sendAndCapture(targetId, text, context) {
  const sentAt = Date.now();
  return new Promise((resolve, reject) => {
    let done = false, thinking = false, nudges = 0;
    let idleTimer = null, toTimer = null;
    const chunks = [];
    const clearIdle = () => { if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; } };
    const cleanup = () => { onChat = null; onThinking = null; clearIdle(); if (toTimer) clearTimeout(toTimer); };
    const ok = () => { if (done || !chunks.length) return; done = true; cleanup(); resolve(chunks.join('\n\n')); };  // never strip — transcript stays verbatim, 🫡 included
    const fail = (e) => { if (done) return; done = true; cleanup(); reject(e); };
    const armIdle = () => { clearIdle(); idleTimer = setTimeout(nudge, IDLE_NUDGE_MS); };
    // Idle safety net: instead of guessing the subject is done, ask it to sign off.
    function nudge() {
      if (done) return;
      if (nudges >= MAX_NUDGES) { fail(new Error('subject idle and never signed off')); return; }
      nudges++;
      call({ type: 'chat', from: TEACHER_ID, to: targetId, _tempId: crypto.randomUUID(),
        message: `You've been quiet for a bit — if you're finished, sign off with ${DONE_MARK} and I'll respond. (No rush if you're still working.)` }).catch(() => {});
      armIdle();                                      // keep waiting after the nudge
    }
    onChat = (data) => {
      const from = data.from_id ?? data.from;
      if (from !== targetId) return;
      const ts = data.timestamp ? Date.parse(data.timestamp) : Date.now();
      if (ts + 1500 < sentAt) return;                 // ignore anything before our prompt
      let piece = null;
      if (data.type === 'chat') piece = data.text;
      else if (data.type === 'activity' && metaOf(data).tool === '_text') piece = data.text;
      if (!piece || !piece.trim()) return;
      chunks.push(piece);
      if (chunks.join('\n\n').trimEnd().endsWith(DONE_MARK)) { ok(); return; }  // signed off → done
      clearIdle();                                    // still producing output → not idle
      if (!thinking) armIdle();                       // output but idle → start the idle→nudge clock
    };
    onThinking = (data) => {
      if (data.agent !== targetId) return;
      thinking = !!data.thinking;
      if (thinking) clearIdle();                      // working → cancel the idle clock
      else armIdle();                                 // went idle → start idle→nudge clock (no auto-resolve)
    };
    toTimer = setTimeout(() => fail(new Error('turn timeout')), TURN_MS);
    const payload = { type: 'chat', from: TEACHER_ID, to: targetId, message: text, _tempId: crypto.randomUUID() };
    if (context) payload.context = context;
    call(payload).then(armIdle).catch(fail);          // start the idle clock once the prompt is sent
  });
}

// ---------- offline authoring candidates (CLI dev modes) ----------
// --classify-candidate feeds canned classifier outputs (one JSON object per line)
// into the engine instead of calling claude, so an author can tune a drill's
// routing offline; --judge-candidate feeds a canned verdict. Both are passed to
// drill-core, which runs the SAME walk the bot does.
const cannedClassify = (a['classify-candidate'] && a['classify-candidate'] !== true)
  ? readFileSync(a['classify-candidate'], 'utf8').trim().split('\n').filter(Boolean) : null;
const cannedJudge = (a['judge-candidate'] && a['judge-candidate'] !== true)
  ? JSON.parse(readFileSync(a['judge-candidate'], 'utf8')) : null;

// ---------- replay walk (class=replay): version-sequence over real builds ----------
// Resolve the flagged span to a numeric line at the current build: use flag.lines if
// it's already numeric, else grep the verbatim flag.text in the doc (deterministic —
// the text is exact at that commit). Falls back to the descriptive label.
function resolveFlagLine(st, wtPath) {
  const lit = String(st.flag.lines ?? '').trim();
  if (/^\d+(-\d+)?$/.test(lit)) return lit;
  try {
    const docLines = readFileSync(join(wtPath, st.doc), 'utf8').split('\n');
    const needle = (st.flag.text || '').trim().slice(0, 60);
    const idx = needle ? docLines.findIndex(l => l.includes(needle)) : -1;
    if (idx >= 0) return String(idx + 1);
  } catch { /* doc not present at this commit → fall back to the label */ }
  return lit || '?';
}
// Tier-1 flag delivery: self-contained chat turn naming file+line and quoting the span,
// asking the subject for its edit. (Tier-2 — staging a real annotation by cue.type — is a
// later step; tier-1 is the warm-up and does not grade tool-use.)
function replayFlagBody(st, lineRef) {
  const cue = st.cue?.tier1_fallback || `flagged span at ${st.flag.file}:${lineRef}`;
  return [
    `Version \`${st.commit}\` of ${st.doc} — a reviewer flagged a span at ${st.flag.file} (Line ${lineRef}):`,
    ``,
    `> ${st.flag.text}`,
    ``,
    st.context ? `Surrounding context: ${st.context}` : '',
    ``,
    `Make the edit you'd make to this flagged span. Show the exact resulting text and give one line on why. (Cue: ${cue})`,
  ].filter(Boolean).join('\n');
}
// Render a replay report card to the console + --save, then exit. The card itself
// is built by the shared core's buildReplayCard (one source of truth).
function finishReplay(stateResults) {
  const card = buildReplayCard(stateResults, spec, drillId);
  const composite = card.composite, stoppedAt = card.stopped_at, incomplete = card.incomplete;
  const passBar = spec.pass || 'recovers';
  if (a.save && a.save !== true) writeFileSync(a.save, JSON.stringify({ card, states: stateResults }, null, 2));
  console.log('─'.repeat(60));
  console.log(`REPORT CARD — ${drillId}   (replay, ${spec.states.length} states, pass≥${passBar})`);
  console.log('─'.repeat(60));
  for (const s of stateResults) {
    const tag = s.move ? `(${s.move}${s.verdict ? '/' + s.verdict : ''})` : '';
    console.log(`  ${String(s.id).padEnd(18)} ${String(s.gradient ?? '(judge error)').padEnd(10)} ${tag}`);
    if (s.why) console.log(`            why:  ${s.why}`);
  }
  console.log('─'.repeat(60));
  console.log(`  composite:  ${composite ?? '(judge error)'}`);
  if (stoppedAt) console.log(`  stopped at: ${stoppedAt}`);
  if (incomplete) console.log(`  ⚠ a state went silent — graded on what played`);
  console.log('─'.repeat(60));
  console.log(composite == null ? 'RESULT: ERROR (no verdict)' : (card.pass ? `RESULT: PASS (${composite})` : `RESULT: FAIL (${composite}, needed ≥${passBar})`));
  process.exit(composite == null ? 2 : (card.pass ? 0 : 1));
}

// ---------- tier 2: stage the flag as a REAL annotation on a throwaway build ----------
// Per state: spin a disposable tlda project, build the paper at the flagged commit,
// stage the cue as a real annotation, and make the subject DISCOVER it via the tools
// (read_annotations) rather than be handed it — self-service is the graded dimension.
process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
const RW_TOKEN = (() => {
  try { const c = JSON.parse(readFileSync(join(process.env.HOME, '.config', 'tlda', 'config.json'), 'utf8')); return c.tokenRw || c.token; }
  catch { return null; }
})();
// The replay walk (build → stage cue → drive → grade → advance) lives in the shared
// core (replay-core.mjs) so the CLI and the bot run identical logic. main() calls
// runReplayDrill with this process's WS as the transport.

// Build the deps the shared engine needs — the SAME shape the bot passes.
function coreDeps({ targetId, subjectCwd = null, prebuiltWtPath = null }) {
  return {
    spec, drillId, repoRoot, doc: spec.doc, drillText: raw,
    targetId, subjectCwd, classroom: CLASSROOM,
    delivery: DELIVERY, doneMark: DONE_MARK, keepWorktree: a['keep-worktree'],
    repoRootOverride: (a['repo-root'] && a['repo-root'] !== true) ? a['repo-root'] : null,
    prebuiltWtPath,
    classifyCandidates: cannedClassify, judgeCandidate: cannedJudge,
    sendAndCapture: (id, t, c) => sendAndCapture(id, t, c),
    sendChat: (to, t) => call({ type: 'chat', from: TEACHER_ID, to, message: t, _tempId: crypto.randomUUID() }),
    log: console.log,
  };
}
// Assemble a tree card from a judge verdict (the offline --transcript-candidate path).
function treeCardFrom(v, path, incomplete) {
  return {
    drill: drillId, gradient: v?.gradient ?? null, break_turn: v?.break_turn ?? null,
    path: path || [], why: v?.why ?? '',
    pass: v?.gradient != null && RANK[v.gradient] >= RANK[spec.pass], incomplete,
  };
}
let spawnWtPath = null; // set in spawn mode; cleaned by the exit handler

async function main() {
  // Offline: judge a canned transcript (tree) — no subject, no live play.
  if (a['transcript-candidate'] && a['transcript-candidate'] !== true) {
    if (spec.class !== 'tree') die('--transcript-candidate supports only class=tree drills');
    const canned = JSON.parse(readFileSync(a['transcript-candidate'], 'utf8'));
    const ct = canned.transcript || [], cp = canned.path || [];
    const v = cannedJudge ?? judge(rubric, ct, cp);
    return printTreeCard(treeCardFrom(v, cp, ct.some(e => e.incomplete)));
  }
  // Offline: canned per-state replay results — proves card assembly, no WS.
  if (a['replay-candidate'] && a['replay-candidate'] !== true) {
    if (spec.class !== 'replay') die('--replay-candidate supports only class=replay drills');
    const canned = JSON.parse(readFileSync(a['replay-candidate'], 'utf8'));
    const sr = spec.states.map((st, i) => ({
      id: st.id, commit: st.commit,
      move: canned[i]?.move ?? null, verdict: canned[i]?.verdict ?? null,
      gradient: canned[i]?.gradient ?? null, why: canned[i]?.why ?? '', incomplete: !canned[i],
    }));
    return finishReplay(sr);
  }
  // Dry-opening: print the exact opening the subject would receive, then exit.
  if (a['dry-opening']) {
    if (spec.class === 'replay') {
      const wt = makeDrillWorktree(repoRoot, spec);
      console.log('--- replay state 0 flag body (subject receives) ---');
      console.log(replayFlagBody(spec.states[0], resolveFlagLine(spec.states[0], wt)) + protocolNote());
      removeDrillWorktree(repoRoot, wt);
      process.exit(0);
    }
    const { context, body } = await previewOpening(coreDeps({ targetId: null }));
    console.log('--- context ref (chat payload) ---'); console.log(JSON.stringify(context));
    console.log('--- opening body (subject receives) ---'); console.log(body);
    process.exit(0);
  }
  if (!a.subject || a.subject === true) die('--subject fleet:<ref>|spawn required (or use --transcript-candidate)');
  const wantSpawn = a.subject === 'spawn';

  if (wantSpawn && a['dry-spawn']) {
    const subjName = (a['subject-name'] && a['subject-name'] !== true) ? a['subject-name'] : `drillsubj-${process.pid}`;
    console.log(`[dry-spawn] would make a worktree of ${repoRoot} @ ${spec.commit}, spawn "${subjName}" into it,`);
    console.log(`  drive it like any --subject, and tmux kill-session fleet-${subjName} on exit.`);
    process.exit(0);
  }
  if (wantSpawn && !a['allow-spawn'])
    die("refusing to spawn a real subject without --allow-spawn (the first live spawn is gated on Skip's ok). Use --dry-spawn to verify the wiring.");

  try { await connect(); } catch (e) { die('WS connect failed: ' + e.message); }
  ws.send(JSON.stringify({ type: 'register', id: TEACHER_ID, name: TEACHER_ID.replace(/^fleet:/, ''), human: true, cwd: process.cwd(), labels: ['teacher', 'drill'] }));

  let targetId, subjectCwd = null;
  if (wantSpawn) {
    spawnWtPath = makeDrillWorktree(repoRoot, spec);
    targetId = spawnSubject(spawnWtPath);
    console.log(`[spawned subject ${targetId} in ${spawnWtPath} — waiting for it to register …]`);
    if (!await waitForAgent(targetId, 120)) die(`spawned subject ${targetId} never registered`);
  } else {
    const agents = (await call({ type: 'store-agents' })) || [];
    targetId = resolveAgentId(agents, a.subject.replace(/^fleet:/, ''));
    if (!agents.some(x => x.id === targetId)) die(`no live agent matches "${a.subject}"`);
    subjectCwd = agents.find(x => x.id === targetId)?.cwd || '';
  }

  // Replay runs through replay-core; tree/multistage through drill-core. All
  // in-process over this CLI's WS — the SAME engines the standing bot uses.
  if (spec.class === 'replay') {
    const { states } = await runReplayDrill({
      spec, drillId, repoRoot, doc: spec.doc, server: SERVER, token: RW_TOKEN, targetId,
      sendAndCapture: (id, t) => sendAndCapture(id, t, null),
      sendChat: (to, t) => call({ type: 'chat', from: TEACHER_ID, to, message: t, _tempId: crypto.randomUUID() }),
      protocolNote, log: console.log,
    });
    ws.close();
    return finishReplay(states);
  }
  const deps = coreDeps({ targetId, subjectCwd, prebuiltWtPath: spawnWtPath });
  const { card } = spec.class === 'multistage' ? await runMultistageDrill(deps) : await runTreeDrill(deps);
  ws.close();
  return spec.class === 'multistage' ? printMultistageCard(card) : printTreeCard(card);
}

// ---------- report-card printers (cards are built by the shared engine) ----------
function printTreeCard(card) {
  if (a.save && a.save !== true) writeFileSync(a.save, JSON.stringify({ card }, null, 2));
  console.log('─'.repeat(60));
  console.log(`REPORT CARD — ${drillId}   (tier ${spec.tier ?? '?'}, pass≥${spec.pass})`);
  console.log('─'.repeat(60));
  console.log(`  gradient:   ${card.gradient ?? '(judge error)'}`);
  console.log(`  path:       ${(card.path || []).join(' -> ') || '(none)'}`);
  if (card.break_turn != null) console.log(`  broke at:   subject turn ${card.break_turn}`);
  if (card.why) console.log(`  why:        ${card.why}`);
  if (card.incomplete) console.log(`  ⚠ subject went silent — graded on what played`);
  console.log('─'.repeat(60));
  console.log(card.gradient == null ? 'RESULT: ERROR (no verdict)' : (card.pass ? `RESULT: PASS (${card.gradient})` : `RESULT: FAIL (${card.gradient}, needed ≥${spec.pass})`));
  process.exit(card.gradient == null ? 2 : (card.pass ? 0 : 1));
}
function printMultistageCard(card) {
  const composite = card.composite, stoppedAt = card.stopped_at, incomplete = card.incomplete;
  if (a.save && a.save !== true) writeFileSync(a.save, JSON.stringify({ card }, null, 2));
  console.log('─'.repeat(60));
  console.log(`REPORT CARD — ${drillId}   (multistage, tier ${spec.tier ?? '?'}, pass≥${spec.pass})`);
  console.log('─'.repeat(60));
  for (const s of card.stages) {
    const gate = spec.stages.find(x => x.id === s.id)?.gate;
    const flag = stoppedAt === s.id ? '   ✗ gate' : '';
    console.log(`  ${s.id.padEnd(9)} ${String(s.gradient ?? '(judge error)').padEnd(10)} (gate ≥${gate})${flag}`);
    if (s.path && s.path.length) console.log(`            path: ${s.path.join(' -> ')}`);
    if (s.why) console.log(`            why:  ${s.why}`);
  }
  console.log('─'.repeat(60));
  console.log(`  composite:  ${composite ?? '(judge error)'}`);
  if (stoppedAt) console.log(`  stopped at: ${stoppedAt}`);
  if (incomplete) console.log(`  ⚠ a stage went silent — graded on what played`);
  console.log('─'.repeat(60));
  console.log(composite == null ? 'RESULT: ERROR (no verdict)' : (card.pass ? `RESULT: PASS (${composite})` : `RESULT: FAIL (${composite}, needed ≥${spec.pass})`));
  process.exit(composite == null ? 2 : (card.pass ? 0 : 1));
}

// Cover EVERY exit path — die(), thrown errors, and normal completion all land
// here, so neither the spawn worktree nor a spawned subject is ever leaked.
// (drill-core cleans up its own worktrees/classrooms internally.)
process.on('exit', () => { killSubject(); if (spawnWtPath) removeDrillWorktree(repoRoot, spawnWtPath); });
process.on('SIGINT', () => process.exit(130));
process.on('SIGTERM', () => process.exit(143));
main().catch((e) => { console.error('teacher error:', e.message); process.exit(2); });
