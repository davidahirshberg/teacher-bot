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
// Identity split (one fleet id can't hold two live sockets):
//   - the RESIDENT holds  fleet:teacher  — who you address; always connected.
//   - each DRILL RUN drives the subject as  fleet:teacher-run  (the engine's
//     --teacher-id), so it never collides with the resident's socket.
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
import { spawn } from 'node:child_process';
import { readFileSync, existsSync, unlinkSync, mkdtempSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir, homedir } from 'node:os';
// class=replay drills are driven IN-PROCESS over the bot's own fleet:teacher
// connection (one readable thread) via the shared engine.
import { runReplayDrill } from './replay-core.mjs';
import { postCard } from '@tlda/client';

const __dirname = dirname(fileURLToPath(import.meta.url));
process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0'; // self-signed localhost cert for the REST calls

// ---------- identity / config ----------
const BOT_KEY = (process.env.TLDA_BOT_NAME || 'teacher').toLowerCase();
const AGENT_ID = 'fleet:' + BOT_KEY;
const DRIVE_ID = process.env.TLDA_TEACHER_DRIVE_ID || 'fleet:teacher-run';
const OWNER_ID = 'fleet:skip';
const TODD_ID = 'fleet:todd';
// Who may command the bot: Skip + Todd (+ any ids in TLDA_TEACHER_ALLOW).
// Agents must not be able to drill each other.
const ALLOWED = new Set([OWNER_ID, TODD_ID,
  ...(process.env.TLDA_TEACHER_ALLOW || '').split(',').map(s => s.trim()).filter(Boolean)]);

const SERVER = process.env.TLDA_SERVER || 'https://localhost:5176';

// The standing-bot lifecycle (register, reconnect, pidfile, addressed-command
// dispatch) is the @tlda/bot harness. We supply identity + who may command it.
const bot = createBot({
  name: BOT_KEY,
  labels: ['bot', 'teacher', 'drill'],
  human: true,
  allow: [...ALLOWED],
  server: SERVER,
});
const sendChat = (to, text) => bot.chat(to, text);
const sendRequest = (msg, timeoutMs) => bot.request(msg, timeoutMs);

const TEACHER_MJS = join(__dirname, 'teacher.mjs');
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
const TURN_MS = (Number(process.env.TLDA_TURN_TIMEOUT) || 180) * 1000;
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
function sendAndCapture(targetId, text) {
  const sentAt = Date.now();
  return new Promise((resolve, reject) => {
    let done = false, thinking = false, nudges = 0, idleTimer = null, toTimer = null;
    const chunks = [];
    const clearIdle = () => { if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; } };
    const cleanup = () => { captureHook = null; thinkingHook = null; clearIdle(); if (toTimer) clearTimeout(toTimer); };
    const ok = () => { if (done || !chunks.length) return; done = true; cleanup(); resolve(chunks.join('\n\n')); };
    const fail = (e) => { if (done) return; done = true; cleanup(); reject(e); };
    const armIdle = () => { clearIdle(); idleTimer = setTimeout(nudge, IDLE_NUDGE_MS); };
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
      if (chunks.join('\n\n').trimEnd().endsWith(DONE_MARK)) { ok(); return; }
      clearIdle();
      if (!thinking) armIdle();
    };
    thinkingHook = (data) => {
      if (data.agent !== targetId) return;
      thinking = !!data.thinking;
      if (thinking) clearIdle(); else armIdle();
    };
    toTimer = setTimeout(() => fail(new Error('turn timeout')), TURN_MS);
    sendChat(targetId, text);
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

// The class of a drill id across all banks, even classes teacher can't run — so
// "drill X with <compliance-drill>" gets an honest error, not a flat "unknown".
function drillClassOf(ref) {
  const norm = s => s.toLowerCase().replace(/[^a-z0-9]+/g, '');
  const target = norm(ref);
  for (const dir of DRILL_DIRS) {
    let specs; try { specs = JSON.parse(readFileSync(join(dir, 'assertions.json'), 'utf8')); } catch { specs = {}; }
    for (const [id, spec] of Object.entries(specs)) {
      if (id === ref || id.toLowerCase() === ref.toLowerCase() || norm(id) === target) return spec?.class || null;
    }
    let files = []; try { files = readdirSync(dir); } catch { files = []; }
    for (const f of files) {
      if (!f.endsWith('.json') || f === 'assertions.json') continue;
      let spec; try { spec = JSON.parse(readFileSync(join(dir, f), 'utf8')); } catch { continue; }
      const id = spec?.id || f.replace(/\.json$/, '');
      if (id === ref || id.toLowerCase() === ref.toLowerCase() || norm(id) === target) return spec?.class || null;
    }
  }
  return null;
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

// "drill <agent> [with <id>]" — also tolerant of "drill <agent> <id>" and voice
// spacing. Returns { agent, drill } (drill may be '').
function parseDrillCmd(rest) {
  const m = rest.match(/^drill\s+(.+)$/i);
  if (!m) return null;
  let body = m[1].trim();
  const wi = body.match(/^(.*?)\s+with\s+(.+)$/i);
  if (wi) return { agent: wi[1].trim().replace(/\s+/g, '-'), drill: wi[2].trim() };
  const parts = body.split(/\s+/);
  const agent = parts.shift().replace(/\s+/g, '-');
  return { agent, drill: parts.join(' ').trim() };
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

function runDrill(job) {
  // Replay drills run IN-PROCESS so the whole conversation is in teacher's own thread.
  if (job.entry.spec.class === 'replay') { runDrillReplay(job); return; }
  // Tree / multistage: spawn the CLI engine under the dedicated driver id.
  const tmp = join(mkdtempSync(join(tmpdir(), 'teacher-card-')), 'card.json');
  const args = [TEACHER_MJS, job.entry.path, '--subject', job.subjectId, '--teacher-id', DRIVE_ID, '--save', tmp];
  const proc = spawn(process.execPath, args, { cwd: __dirname, env: process.env });
  running = { ...job, proc, startedAt: Date.now(), tmp };
  let out = '';
  proc.stdout.on('data', d => { out += d.toString(); });
  proc.stderr.on('data', d => { out += d.toString(); });
  sendChat(job.requester, `🎓 Starting **${job.entry.id}** vs **${job.agentName}** — live drill, I'll post the card when it's done.`);
  proc.on('close', (code) => {
    const finished = running; running = null;
    let report;
    let savedCard = null;
    try {
      const saved = JSON.parse(readFileSync(tmp, 'utf8'));
      savedCard = saved.card;
      report = formatCard(saved.card, finished);
    } catch {
      report = `⚠️ Drill **${finished.entry.id}** vs **${finished.agentName}** produced no card (exit ${code}).\n\n\`\`\`\n${out.trim().slice(-1200) || '(no output)'}\n\`\`\``;
    }
    try { unlinkSync(tmp); } catch {}
    sendChat(finished.requester, report);
    if (savedCard) emitCard(finished.subjectId, finished.entry.id, savedCard, finished);
    drainQueue();
  });
  proc.on('error', (e) => {
    const finished = running; running = null;
    sendChat(finished.requester, `⚠️ Could not launch the drill engine for **${finished.entry.id}**: ${e.message}`);
    drainQueue();
  });
}

// In-process replay drive: the bot itself walks the drill over its own connection,
// so prompts + answers + card all land in teacher's thread.
async function runDrillReplay(job) {
  running = { ...job, startedAt: Date.now(), inProcess: true };
  sendChat(job.requester, `🎓 Starting **${job.entry.id}** vs **${job.agentName}** — driving it here; the conversation will be in my thread. Card when it's done.`);
  const repoRoot = resolveRepoRoot(job.entry.spec.repo);
  try {
    const { card } = await runReplayDrill({
      spec: job.entry.spec, drillId: job.entry.id, repoRoot, doc: job.entry.spec.doc,
      server: SERVER, token: RW_TOKEN, targetId: job.subjectId,
      sendAndCapture, sendChat, protocolNote, log,
    });
    const finished = running; running = null;
    sendChat(finished.requester, formatCard(card, finished));
    emitCard(finished.subjectId, finished.entry.id, card, finished);
  } catch (e) {
    const finished = running || job; running = null;
    sendChat(finished.requester, `⚠️ Drill **${finished.entry.id}** vs **${finished.agentName}** errored: ${e.message}`);
  } finally {
    running = null;
    drainQueue();
  }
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
    '`drill <agent> [with <drill-id>]` — run a drill, card comes back here',
    '`status` — what\'s running + queued',
    '`drills` — available drill ids',
    '`cancel` — abort the running drill',
  ].join('\n');
}

async function handleCommand(requester, rest) {
  const lc = rest.toLowerCase();

  if (/^(help|\?)$/.test(lc)) { sendChat(requester, helpText()); return; }
  if (/^(status|queue)\b/.test(lc)) { sendChat(requester, statusLine()); return; }
  if (/^(drills|list)\b/.test(lc)) {
    const cat = loadCatalog();
    sendChat(requester, `Available drills (${cat.size}):\n` + [...cat.keys()].sort().map(id => `\`${id}\``).join(' · '));
    return;
  }
  if (/^cancel\b/.test(lc)) {
    if (!running) { sendChat(requester, 'Nothing running to cancel.'); return; }
    const r = running; try { r.proc.kill('SIGTERM'); } catch {}
    sendChat(requester, `Cancelling **${r.entry.id}** vs **${r.agentName}**.`);
    return;
  }

  const parsed = parseDrillCmd(rest);
  if (!parsed) return; // not a command we handle

  const catalog = loadCatalog();
  if (!parsed.drill) {
    sendChat(requester, `Which drill? Say \`drill ${parsed.agent} with <id>\`. Options:\n` + [...catalog.keys()].sort().map(id => `\`${id}\``).join(' · '));
    return;
  }
  const { entry, ambiguous } = resolveDrill(catalog, parsed.drill);
  if (ambiguous) { sendChat(requester, `"${parsed.drill}" matches several: ${ambiguous.map(x => `\`${x}\``).join(', ')} — be specific.`); return; }
  if (!entry) {
    const cls = drillClassOf(parsed.drill);
    if (cls && !['tree', 'multistage'].includes(cls))
      sendChat(requester, `"${parsed.drill}" is a \`${cls}\` drill — teacher runs tree/multistage drills (use \`run-drill.mjs\` for that one). Say \`drills\` for what I can run.`);
    else
      sendChat(requester, `No drill "${parsed.drill}". Say \`drills\` to list them.`);
    return;
  }

  const subj = await resolveSubject(parsed.agent);
  if (!subj.live) { sendChat(requester, `No live agent matches "${parsed.agent}" — is it awake?`); return; }
  if (subj.id === AGENT_ID || subj.id === DRIVE_ID) { sendChat(requester, `I can't drill myself.`); return; }

  const job = { requester, agentName: parsed.agent, subjectId: subj.id, entry };
  const pos = enqueue(job);
  if (running && running !== job && queue.includes(job)) {
    sendChat(requester, `Queued **${entry.id}** vs **${parsed.agent}** — behind ${pos} (one drill at a time).`);
  }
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
  for (const cmd of ['drill foc-review with WRITE-02', 'drill foc review with write 02', 'drill conc3', 'status']) {
    console.log(`  parse("${cmd}") -> ${JSON.stringify(parseDrillCmd(cmd))}`);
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
log(`starting — banks: ${DRILL_DIRS.length}, engine: ${existsSync(TEACHER_MJS) ? 'ok' : 'MISSING'}`);
if (!existsSync(TEACHER_MJS)) { console.error(`[${BOT_KEY}] teacher.mjs not found at ${TEACHER_MJS}`); process.exit(1); }
// @tlda/bot owns the pidfile (singleton), register, reconnect, and signal cleanup.
bot.start();
