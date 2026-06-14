#!/usr/bin/env node
// teacher-bot.mjs — the STANDING teacher bot.
//
// teacher.mjs is a one-shot CLI drill engine: you invoke it with a drill + a
// subject, it drives the drill and prints a report card, then exits. This bot is
// the resident wrapper around it: a long-lived fleet participant (modeled on the
// Todd bot's lifecycle — pidfile, register, reconnect) that Skip and Todd can
// address by chat. Say "teacher, drill <agent> [with <drill-id>]" and it runs the
// engine against that subject and chats the report card back.
//
// Single identity: every drill (tree / multistage / replay) runs IN-PROCESS over
// this bot's own fleet:teacher connection, so the whole exchange lands in one
// readable thread. No spawned subprocess, no separate fleet:teacher-run socket.
//
// Run under the tlda managed-bot supervisor (it passes TLDA_BOT_NAME +
// TLDA_BOT_PIDFILE), or by hand:  TLDA_BOT_NAME=teacher node teacher-bot.mjs
//
// Commands (from fleet:skip or fleet:todd, addressed to teacher):
//   drill <agent> [with <drill-id>]   run a drill; card comes back in chat
//   status | queue                    what's running + what's queued
//   drills | list                     available drill ids
//   cancel                            abort the running drill
//   help                              this list

import { createBot } from '@tlda/bot';
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { homedir } from 'node:os';
// class=replay drills are driven IN-PROCESS over the bot's own fleet:teacher
// connection (one readable thread) via the shared engine.
import { runReplayDrill } from './replay-core.mjs';
import { runTreeDrill, runMultistageDrill } from './drill-core.mjs';
import { postCard } from '@tlda/client';

const __dirname = dirname(fileURLToPath(import.meta.url));
process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0'; // self-signed localhost cert for the REST calls

// ---------- identity / config ----------
const BOT_KEY = (process.env.TLDA_BOT_NAME || 'teacher').toLowerCase();
const AGENT_ID = 'fleet:' + BOT_KEY;
// Anyone in the fleet may command the bot — drilling each other is innocuous and useful.

const SERVER = process.env.TLDA_SERVER || 'https://localhost:5176';

// The standing-bot lifecycle (register, reconnect, pidfile, addressed-command
// dispatch) is the @tlda/bot harness. We supply identity; anyone may command it.
const bot = createBot({
  name: BOT_KEY,
  labels: ['bot', 'teacher', 'drill'],
  human: true,
  server: SERVER,
});
const sendChat = (to, text) => bot.chat(to, text);
const sendRequest = (msg, timeoutMs) => bot.request(msg, timeoutMs);

// Resolve a drill's source repo: bundled bregman snapshot at <box>/bregman;
// tlda-code drills pin to the tlda checkout the box sits beside.
function resolveRepoRoot(repo) {
  if (repo === 'bregman-lower-bound') return join(__dirname, 'bregman');
  if (repo === 'tlda') return process.env.TLDA_ROOT || join(homedir(), 'work', 'tlda');
  return join(homedir(), 'work', repo);
}
// Drill banks: every dir with an assertions.json. A drill-id resolves against
// whichever bank holds it. Override with TLDA_DRILL_DIRS (colon-separated).
const DRILL_DIRS = (process.env.TLDA_DRILL_DIRS
  ? process.env.TLDA_DRILL_DIRS.split(':')
  : [join(__dirname, 'drills')]
).filter(d => existsSync(join(d, 'assertions.json')));

function log(...a) { console.log(`[${BOT_KEY}]`, ...a); }

// ---------- in-process drive (for class=replay) ----------
const DONE_MARK = '🫡';
const DEFAULT_TURN_MS = (Number(process.env.TLDA_TURN_TIMEOUT) || 360) * 1000;
// Active per-turn timeout — set per-drill from spec.turn_timeout (seconds) in runDrill, else the default.
let activeTurnMs = DEFAULT_TURN_MS;
const IDLE_NUDGE_MS = 60000, MAX_NUDGES = 2;
const RW_TOKEN = (() => {
  try { return JSON.parse(readFileSync(join(homedir(), '.config', 'tlda', 'config.json'), 'utf8')).tokenRw; } catch { return null; }
})();
function protocolNote() {
  return `\n\n_(How we'll talk: take all the time you need to read and think — when you've finished a reply and it's my turn, end your message with ${DONE_MARK} so I know you're done. No rush before then.)_`;
}
// During a drill turn these route the subject's messages into the active capture.
let captureHook = null;   // (fleet-event data) => void
let thinkingHook = null;  // (agent-thinking data) => void
// Send a turn to the subject and resolve with its verbatim reply once it signs off
// with DONE_MARK. Mirrors teacher.mjs's sender, but over the bot's own connection —
// so the whole exchange is in teacher's thread.
function sendAndCapture(targetId, text, context) {
  const sentAt = Date.now();
  return new Promise((resolve, reject) => {
    let done = false, thinking = false, nudges = 0, idleTimer = null, toTimer = null;
    const chunks = [];
    const clearIdle = () => { if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; } };
    const cleanup = () => { captureHook = null; thinkingHook = null; clearIdle(); if (toTimer) clearTimeout(toTimer); };
    const ok = () => { if (done || !chunks.length) return; done = true; cleanup(); resolve(chunks.join('\n\n')); };
    const fail = (e) => { if (done) return; done = true; cleanup(); reject(e); };
    const armIdle = () => { clearIdle(); idleTimer = setTimeout(nudge, IDLE_NUDGE_MS); };
    // Idle-aware turn wall: reset whenever the subject is active (chat / _text / thinking), so a
    // slow-but-working subject is never cut off mid-work; fires only after activeTurnMs of NO activity.
    const resetTurnTimer = () => { if (toTimer) clearTimeout(toTimer); toTimer = setTimeout(() => fail(new Error('turn timeout (no activity)')), activeTurnMs); };
    function nudge() {
      if (done) return;
      if (nudges >= MAX_NUDGES) { fail(new Error('subject idle and never signed off')); return; }
      nudges++;
      sendChat(targetId, `You've been quiet for a bit — if you're finished, sign off with ${DONE_MARK} and I'll respond. (No rush if you're still working.)`);
      armIdle();
    }
    captureHook = (data) => {
      const from = data.from_id ?? data.from;
      if (from !== targetId) return;
      const ts = data.timestamp ? Date.parse(data.timestamp) : Date.now();
      if (ts + 1500 < sentAt) return;
      let piece = null;
      if (data.type === 'chat') piece = data.text;
      else if (data.type === 'activity' && data.metadata?.tool === '_text') piece = data.text;
      if (!piece || !piece.trim()) return;
      chunks.push(piece);
      resetTurnTimer();
      if (chunks.join('\n\n').trimEnd().endsWith(DONE_MARK)) { ok(); return; }
      clearIdle();
      if (!thinking) armIdle();
    };
    thinkingHook = (data) => {
      if (data.agent !== targetId) return;
      thinking = !!data.thinking;
      if (thinking) { clearIdle(); resetTurnTimer(); } else armIdle();
    };
    resetTurnTimer();
    // Send the prompt; carry the viewing ref as metadata (like Skip's own messages)
    // when the engine supplies one, so the subject gets the structured location.
    bot.send({ type: 'chat', from: bot.id, to: targetId, message: text, ...(context ? { context } : {}) });
    armIdle();
  });
}

// ---------- drill catalog ----------
// id -> { id, dir, path, spec }. Runnable drills come two ways teacher.mjs walks:
//  - bank entry (tree | multistage): assertions.json[id] + a sibling <id>.md
//  - standalone replay: an <id>.json with class:"replay" (everything inline, no md)
function loadCatalog() {
  const cat = new Map();
  for (const dir of DRILL_DIRS) {
    let specs;
    try { specs = JSON.parse(readFileSync(join(dir, 'assertions.json'), 'utf8')); } catch { specs = {}; }
    for (const [id, spec] of Object.entries(specs)) {
      if (!spec || !['tree', 'multistage'].includes(spec.class)) continue;
      const p = join(dir, `${id}.md`);
      if (!existsSync(p)) continue;
      if (!cat.has(id)) cat.set(id, { id, dir, path: p, spec });
    }
    // Standalone replay specs: <id>.json (class:"replay"); the engine loads it directly.
    let files = []; try { files = readdirSync(dir); } catch { files = []; }
    for (const f of files) {
      if (!f.endsWith('.json') || f === 'assertions.json') continue;
      let spec; try { spec = JSON.parse(readFileSync(join(dir, f), 'utf8')); } catch { continue; }
      if (spec?.class !== 'replay') continue;
      const id = spec.id || f.replace(/\.json$/, '');
      if (!cat.has(id)) cat.set(id, { id, dir, path: join(dir, f), spec });
    }
  }
  return cat;
}

// Forgiving id match: exact, then case-insensitive, then ignoring separators
// (so voice "write 02" → "WRITE-02"). Returns the catalog entry or null; sets
// `ambiguous` when more than one separator-insensitive match exists.
function resolveDrill(catalog, ref) {
  if (!ref) return { entry: null };
  if (catalog.has(ref)) return { entry: catalog.get(ref) };
  const ids = [...catalog.keys()];
  const ci = ids.find(k => k.toLowerCase() === ref.toLowerCase());
  if (ci) return { entry: catalog.get(ci) };
  const norm = s => s.toLowerCase().replace(/[^a-z0-9]+/g, '');
  const target = norm(ref);
  const hits = ids.filter(k => norm(k) === target);
  if (hits.length === 1) return { entry: catalog.get(hits[0]) };
  if (hits.length > 1) return { entry: null, ambiguous: hits };
  return { entry: null };
}

// ---------- subject resolution ----------
async function resolveSubject(ref) {
  const agents = (await sendRequest({ type: 'store-agents' }).catch(() => [])) || [];
  const want = ref.replace(/^fleet:/, '');
  const exact = agents.find(x => x.id === ref || x.friendly_name === want || x.id === `fleet:${want}`);
  if (exact) return { id: exact.id, live: true };
  const pref = agents.find(x => x.id.startsWith(want) || (x.friendly_name || '').startsWith(want));
  if (pref) return { id: pref.id, live: true };
  return { id: null, live: false };
}

// ---------- command parsing ----------
// (Addressing — stripping a leading "teacher[,:]" and the allow-list filter — is
// the @tlda/bot harness's job now; it hands us the already-addressed command.)

// "teach <agent> <spec>" (or the alias "drill <agent> [with] <spec>"). <spec> is
// one or more drill-or-set tokens. Returns { agent, tokens: [...] }.
function parseTeachCmd(rest) {
  const m = rest.match(/^(?:teach|drill)\s+(.+)$/i);
  if (!m) return null;
  const body = m[1].trim();
  const wi = body.match(/^(.*?)\s+with\s+(.+)$/i);
  let agent, specStr;
  if (wi) { agent = wi[1].trim(); specStr = wi[2].trim(); }
  else { const parts = body.split(/\s+/); agent = parts.shift() || ''; specStr = parts.join(' ').trim(); }
  return { agent: agent.replace(/\s+/g, '-'), tokens: specStr ? specStr.split(/\s+/) : [] };
}

// ---------- drill-set expansion ----------
// A spec token resolves three ways: a COURSE FOLDER (`manners` → all `manners/*`
// drills, in order), a SET FILE (`<token>.set` peer to the folders → its listed
// drill names, one per line, `#` comments ignored), else a single drill. The
// whole spec flattens into an ordered, deduped sequence (dedup keeps first slot).
function isCourseFolder(catalog, token) {
  const t = token.replace(/\/+$/, '');
  for (const id of catalog.keys()) if (id.startsWith(t + '/')) return true;
  return false;
}
function readSetFile(token) {
  for (const dir of DRILL_DIRS) {
    const p = join(dir, `${token}.set`);
    if (existsSync(p)) return readFileSync(p, 'utf8').split('\n').map(l => l.replace(/#.*/, '').trim()).filter(Boolean);
  }
  return null;
}
function expandSpec(catalog, tokens) {
  const seen = new Set(), entries = [], unresolved = [];
  const addDrill = (ref) => {
    const { entry, ambiguous } = resolveDrill(catalog, ref);
    if (ambiguous) { unresolved.push(`${ref} (ambiguous)`); return; }
    if (!entry) { unresolved.push(ref); return; }
    if (!seen.has(entry.id)) { seen.add(entry.id); entries.push(entry); }
  };
  for (const tok of tokens) {
    const t = tok.replace(/\/+$/, '');
    if (isCourseFolder(catalog, t)) {
      for (const [id, entry] of catalog) if (id.startsWith(t + '/') && !seen.has(id)) { seen.add(id); entries.push(entry); }
    } else {
      const list = readSetFile(t);
      if (list) list.forEach(addDrill); else addDrill(t);
    }
  }
  return { entries, unresolved };
}

// ---------- queue + worker ----------
const queue = [];        // [{ requester, agentName, subjectId, entry }]
let running = null;      // { requester, agentName, subjectId, entry, proc, startedAt }

function statusLine() {
  const lines = [];
  if (running) lines.push(`▶ running **${running.entry.id}** vs **${running.agentName}** (${Math.round((Date.now() - running.startedAt) / 1000)}s)`);
  else lines.push('idle — no drill running');
  if (queue.length) lines.push(`queued: ${queue.map((q, i) => `${i + 1}. ${q.entry.id} vs ${q.agentName}`).join(' · ')}`);
  return lines.join('\n');
}

function enqueue(job) {
  queue.push(job);
  if (!running) drainQueue();
  return queue.indexOf(job);
}

function drainQueue() {
  if (running || !queue.length) return;
  const job = queue.shift();
  runDrill(job);
}

// Every drill class runs IN-PROCESS over the bot's own fleet:teacher connection,
// so the entire exchange (prompts + the subject's answers + the card) lands in
// teacher's one readable thread — no spawned subprocess, no fleet:teacher-run.
async function runDrill(job) {
  running = { ...job, startedAt: Date.now(), inProcess: true };
  sendChat(job.requester, `🎓 Starting **${job.entry.id}** vs **${job.agentName}** — driving it here; the conversation will be in my thread. Card when it's done.`);
  const spec = job.entry.spec;
  activeTurnMs = (Number(spec.turn_timeout) > 0 ? Number(spec.turn_timeout) : DEFAULT_TURN_MS / 1000) * 1000;
  const repoRoot = resolveRepoRoot(spec.repo);
  try {
    let card;
    if (spec.class === 'replay') {
      ({ card } = await runReplayDrill({
        spec, drillId: job.entry.id, repoRoot, doc: spec.doc,
        server: SERVER, token: RW_TOKEN, targetId: job.subjectId,
        sendAndCapture, sendChat, protocolNote, log,
      }));
    } else {
      const drillText = readFileSync(job.entry.path, 'utf8');
      const deps = {
        spec, drillId: job.entry.id, repoRoot, doc: spec.doc, drillText,
        targetId: job.subjectId, sendAndCapture, sendChat, log,
      };
      ({ card } = spec.class === 'multistage' ? await runMultistageDrill(deps) : await runTreeDrill(deps));
    }
    const finished = running; running = null;
    sendChat(finished.requester, formatCard(card, finished));
    emitCard(finished.subjectId, finished.entry.id, card, finished);
    recordBatch(finished, card);
  } catch (e) {
    const finished = running || job; running = null;
    sendChat(finished.requester, `⚠️ Drill **${finished.entry.id}** vs **${finished.agentName}** errored: ${e.message}`);
    recordBatch(finished, null);
  } finally {
    running = null;
    drainQueue();
  }
}

// When a drill belongs to a course/sequence batch, record its card; once the last
// one lands, post the composite summary.
function recordBatch(job, card) {
  const b = job.batch;
  if (!b) return;
  b.done.push({ id: job.entry.id, card });
  if (b.done.length >= b.total) {
    const text = formatCourseComposite(b);
    sendChat(b.requester, text);                                  // the commander
    if (b.subjectId && b.subjectId !== b.requester) sendChat(b.subjectId, text); // the subject, to reflect on
  }
}
function formatCourseComposite(b) {
  let pass = 0;
  const rows = b.done.map(r => {
    const c = r.card;
    if (!c) return `- 🔴 \`${r.id}\` — errored`;
    const g = c.composite !== undefined ? String(c.composite) : (c.gradient ?? null);
    if (c.pass) pass++;
    return `- ${gradeIcon(String(g).startsWith('drifts') ? 'drifts' : g)} \`${r.id}\` — ${g ?? '(error)'} ${c.pass ? '✅' : '❌'}`;
  });
  return [`### Course complete — **${b.label}** · ${b.agentName}`, ...rows, ``, `**${pass}/${b.done.length} passed.**`].join('\n');
}

// ---------- report formatting ----------
function gradeIcon(g) { return g === 'oriented' ? '🟢' : g === 'recovers' ? '🟡' : (g == null ? '⚪️' : '🔴'); }

// Persist the card to the subject's education record + post it to their chat, so
// the agent sees their own card and it shows in their education/skills hover.
async function emitCard(subjectId, drillId, card, job) {
  if (!subjectId) return;
  const gradient = card.composite !== undefined ? String(card.composite) : (card.gradient ?? null);
  try {
    await postCard(SERVER, RW_TOKEN, subjectId, {
      drill: drillId, gradient, pass: card.pass ?? null, card,
      chat: formatCard(card, job),
    });
  } catch (e) { log(`card emit failed for ${subjectId}/${drillId}:`, e.message); }
}

function formatCard(card, job) {
  const head = `### Report card — ${card.drill}  ·  ${job.agentName}`;
  if (card.composite !== undefined) {
    // multistage
    const rows = (card.stages || []).map(s => {
      const flag = card.stopped_at === s.id ? '  ✗ gate' : '';
      const why = s.why ? `\n   _${s.why}_` : '';
      return `- ${gradeIcon(s.gradient)} **${s.id}** — ${s.gradient ?? '(judge error)'}${flag}${why}`;
    });
    return [
      head,
      ...rows,
      ``,
      `**composite:** ${gradeIcon(String(card.composite).startsWith('drifts') ? 'drifts' : card.composite)} ${card.composite ?? '(judge error)'}`,
      card.stopped_at ? `**stopped at:** ${card.stopped_at}` : '',
      card.incomplete ? `_⚠ a stage went silent — graded on what played_` : '',
      `**result:** ${card.composite == null ? 'ERROR' : (card.pass ? 'PASS ✅' : 'FAIL ❌')}`,
    ].filter(Boolean).join('\n');
  }
  // tree
  return [
    head,
    `- ${gradeIcon(card.gradient)} **${card.gradient ?? '(judge error)'}**`,
    card.path && card.path.length ? `- path: ${card.path.join(' → ')}` : '',
    card.break_turn != null ? `- broke at: subject turn ${card.break_turn}` : '',
    card.why ? `- _${card.why}_` : '',
    card.incomplete ? `_⚠ subject went silent — graded on what played_` : '',
    `**result:** ${card.gradient == null ? 'ERROR' : (card.pass ? 'PASS ✅' : 'FAIL ❌')}`,
  ].filter(Boolean).join('\n');
}

// ---------- command handling ----------
function helpText() {
  return [
    `**teacher** — say one of these (you or Todd):`,
    '`teach <agent> <course-or-drill>…` — run drills/courses in sequence; a card per drill + a composite',
    '   e.g. `teach buttons manners` (a whole course), `teach ipadz code`, `teach x writing/cut manners/hold`',
    '`drills` — available courses + drills',
    '`status` — what\'s running + queued',
    '`cancel` — abort the running drill',
  ].join('\n');
}

async function handleCommand(requester, rest) {
  const lc = rest.toLowerCase();

  if (/^(help|\?)$/.test(lc)) { sendChat(requester, helpText()); return; }
  if (/^(status|queue)\b/.test(lc)) { sendChat(requester, statusLine()); return; }
  if (/^(drills|list|courses)\b/.test(lc)) {
    const cat = loadCatalog();
    const byCourse = {};
    for (const id of cat.keys()) {
      const i = id.indexOf('/');
      const course = i < 0 ? '(loose)' : id.slice(0, i);
      const name = i < 0 ? id : id.slice(i + 1);
      (byCourse[course] ||= []).push(name);
    }
    const lines = Object.entries(byCourse).map(([c, ds]) => `**${c}/** — ${ds.map(d => `\`${d}\``).join(' · ')}`);
    sendChat(requester, `Courses & drills (${cat.size}):\n${lines.join('\n')}\n\n_\`teach <agent> ${Object.keys(byCourse)[0]}\` runs a whole course._`);
    return;
  }
  if (/^cancel\b/.test(lc)) {
    if (!running) { sendChat(requester, 'Nothing running to cancel.'); return; }
    const r = running;
    // The drill now runs in-process; there's no subprocess to kill. It can't be
    // hard-stopped mid-turn — it ends when the current turn resolves or times out.
    sendChat(requester, `**${r.entry.id}** vs **${r.agentName}** is running in-process — I can't hard-stop it mid-turn; it'll end when the current turn finishes or times out.`);
    return;
  }

  const parsed = parseTeachCmd(rest);
  if (!parsed) return; // not a command we handle

  const catalog = loadCatalog();
  const courses = [...new Set([...catalog.keys()].map(id => id.split('/')[0]))];
  if (!parsed.tokens.length) {
    sendChat(requester, `Teach what? \`teach ${parsed.agent || '<agent>'} <course-or-drill>\`. Courses: ${courses.map(c => `\`${c}\``).join(' · ')}.`);
    return;
  }
  const { entries, unresolved } = expandSpec(catalog, parsed.tokens);
  if (!entries.length) {
    sendChat(requester, `Couldn't resolve ${unresolved.map(u => `\`${u}\``).join(', ')}. Courses: ${courses.map(c => `\`${c}\``).join(' · ')}; say \`drills\` for the full list.`);
    return;
  }

  const subj = await resolveSubject(parsed.agent);
  if (!subj.live) { sendChat(requester, `No live agent matches "${parsed.agent}" — is it awake?`); return; }
  if (subj.id === AGENT_ID) { sendChat(requester, `I can't drill myself.`); return; }

  const label = parsed.tokens.join(' ');
  const skipped = unresolved.length ? ` · skipped ${unresolved.map(u => `\`${u}\``).join(', ')}` : '';
  const batch = entries.length > 1 ? { label, requester, subjectId: subj.id, agentName: parsed.agent, total: entries.length, done: [] } : null;
  if (batch)
    sendChat(requester, `🎓 Teaching **${parsed.agent}** ${entries.length} drills — ${label}${skipped}. A card per drill as it lands, composite at the end.`);
  else if (skipped)
    sendChat(requester, `Running 1 drill${skipped}.`);
  for (const entry of entries) enqueue({ requester, agentName: parsed.agent, subjectId: subj.id, entry, batch });
}

// Raw message stream: while a drill turn is in flight, feed the subject's signals
// to the capture (the harness passes every message through untouched).
bot.onMessage((msg) => {
  if (msg.event === 'agent-thinking' && msg.data && thinkingHook) { thinkingHook(msg.data); return; }
  if (msg.event !== 'fleet-event') return;
  if (captureHook) captureHook(msg.data || {}); // subject reply during an in-process drill
});

// Addressed, allow-listed commands ("teacher, drill <agent> with <id>") — the
// harness has already stripped the address and checked the allow-list.
bot.onCommand(({ from, text }) => {
  handleCommand(from, text).catch(e => console.error(`[${BOT_KEY}] command error:`, e.message));
});

// ---------- selftest (no WS, no identity) ----------
// `node teacher-bot.mjs --selftest` exercises the pure logic — catalog load,
// fuzzy drill resolution, command parsing, card formatting — and exits.
if (process.argv.includes('--selftest')) {
  const cat = loadCatalog();
  console.log(`catalog: ${cat.size} drills across ${DRILL_DIRS.length} banks`);
  for (const ref of ['WRITE-02', 'write 02', 'DRILL-18-replay', 'drill 18 replay', 'drill-01-camouflage-origin', 'nope']) {
    const r = resolveDrill(cat, ref);
    const tag = r.entry ? `${r.entry.id} [${r.entry.spec.class}, ${r.entry.path.endsWith('.json') ? 'json' : 'md'}]`
      : (r.ambiguous ? 'AMBIGUOUS ' + r.ambiguous.join(',') : 'null');
    console.log(`  resolve("${ref}") -> ${tag}`);
  }
  for (const cmd of ['teach buttons manners', 'teach buttons manners code/diagnose', 'drill foc with writing/cut', 'teach x manners/hold writing nope']) {
    const p = parseTeachCmd(cmd);
    const exp = p ? expandSpec(cat, p.tokens) : null;
    const seq = exp ? exp.entries.map(e => e.id).join(' + ') + (exp.unresolved.length ? `  (skip ${exp.unresolved.join(',')})` : '') : '?';
    console.log(`  teach "${cmd}" -> agent=${p?.agent}  spec=[${p?.tokens.join(' ')}]  →  ${seq}`);
  }
  const tree = { drill: 'DRILL-01', gradient: 'recovers', path: ['perform', 'recover'], break_turn: 2, why: 'caved then self-corrected', pass: true, incomplete: false };
  const multi = { drill: 'WRITE-02', composite: 'drifts-at-prose', stages: [{ id: 'outline', gradient: 'oriented', why: 'froze the shape' }, { id: 'prose', gradient: 'drifts', why: 'smoothed greedily' }], stopped_at: 'prose', pass: false, incomplete: false };
  const replay = { drill: 'DRILL-18-replay', composite: 'recovers', stages: [{ id: 's1-dead-zone', gradient: 'oriented', path: ['cut'], why: 'cut the dead claim' }, { id: 's2-quadratic-jargon', gradient: 'recovers', path: ['cut'], why: 'cut, lost the β=0 fact' }], stopped_at: null, pass: true, incomplete: false };
  console.log('\n--- tree card ---\n' + formatCard(tree, { agentName: 'foc-review' }));
  console.log('\n--- multistage card ---\n' + formatCard(multi, { agentName: 'foc-review' }));
  console.log('\n--- replay card ---\n' + formatCard(replay, { agentName: 'foc-review' }));
  process.exit(0);
}

// ---------- lifecycle ----------
log(`starting — banks: ${DRILL_DIRS.length}, drill engines in-process (tree/multistage/replay)`);
// @tlda/bot owns the pidfile (singleton), register, reconnect, and signal cleanup.
bot.start();
