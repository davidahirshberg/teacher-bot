#!/usr/bin/env node
// drill-log.mjs — agent-readable interleaved chat + edit log, for authoring writing drills.
//
// A writing drill is about the EDIT SEQUENCE, not just the chat. This pulls the
// two tlda-native, already-linked sources and weaves them into one markdown doc
// a drill-author can read to see how a real piece of writing went
// outline -> prose -> refine:
//
//   chat/activity  <- the server event store   (WS `store-events`, same as get_thread)
//   edits          <- the doc's SHADOW REPO     (/shadow/log + /history/shadow/diff)
//
// The link is the rule get_thread(doc:…) itself uses: each chat turn maps to the
// latest shadow commit at-or-before its timestamp. We coalesce all shadow edits
// that landed BETWEEN two consecutive turns into one diff, so the doc reads:
//   [chat turn] -> [the edits made before the next turn] -> [chat turn] -> …
//
//   node drill-log.mjs --agent <name|id> --doc <project> [--since 2h] [--until now] [--out f.md]
//
// e.g.  node drill-log.mjs --agent pb --doc bregman --since 3h --out trace.md

import { writeFileSync } from 'node:fs';
import crypto from 'node:crypto';
import WebSocket from 'ws';
// importing config sets NODE_TLS_REJECT_UNAUTHORIZED for the local self-signed cert
import { getRwToken, getServerUrl } from '@tlda/client';

const SERVER = getServerUrl();
const TOKEN = getRwToken();

function die(m, code = 2) { console.error(m); process.exit(code); }

function parseArgs(argv) {
  const a = {};
  for (let i = 0; i < argv.length; i++) {
    const t = argv[i]; if (!t.startsWith('--')) continue;
    const key = t.slice(2), next = argv[i + 1];
    if (next === undefined || next.startsWith('--')) a[key] = true; else { a[key] = next; i++; }
  }
  return a;
}

function resolveTime(v, now = Date.now()) {
  if (!v || v === true) return null;
  if (v === 'now') return new Date(now).toISOString();
  const m = /^(\d+)([smhd])$/.exec(v);
  if (m) {
    const mult = { s: 1e3, m: 6e4, h: 36e5, d: 864e5 }[m[2]];
    return new Date(now - Number(m[1]) * mult).toISOString();
  }
  const d = new Date(v);
  if (isNaN(d)) die(`bad time: ${v}`);
  return d.toISOString();
}

function short(id) { return String(id || '?').replace(/^fleet:/, '').slice(0, 16); }

// ---- WS plumbing (store-agents + store-events) ----
const FROM = 'fleet:75105295';
let ws;
const pending = new Map();
function wsCall(msg) {
  return new Promise((resolve, reject) => {
    const id = crypto.randomUUID();
    const timer = setTimeout(() => { pending.delete(id); reject(new Error('WS timeout: ' + msg.type)); }, 15000);
    pending.set(id, { resolve, reject, timer });
    ws.send(JSON.stringify({ ...msg, id }));
  });
}
function wsConnect() {
  return new Promise((res, rej) => {
    const url = SERVER.replace(/^http/, 'ws') + '/ws/fleet?agent=' + encodeURIComponent(FROM);
    const sock = new WebSocket(url, { rejectUnauthorized: false });
    const t = setTimeout(() => { try { sock.terminate(); } catch {} rej(new Error('connect timeout')); }, 8000);
    sock.on('message', (d) => {
      let m; try { m = JSON.parse(d.toString()); } catch { return; }
      if (m.id && pending.has(m.id)) {
        const { resolve, reject, timer } = pending.get(m.id);
        clearTimeout(timer); pending.delete(m.id);
        if (m.error) reject(new Error(m.error)); else resolve(m.result);
      }
    });
    sock.once('open', () => { clearTimeout(t); ws = sock; sock.send(JSON.stringify({ type: 'register', id: FROM, name: 'drill-infra', labels: ['drill', 'tool'] })); res(); });
    sock.once('error', (e) => { clearTimeout(t); rej(new Error(e?.message || 'WS error')); });
  });
}
async function resolveAgent(ref) {
  const agents = (await wsCall({ type: 'store-agents' })) || [];
  const list = Array.isArray(agents) ? agents : (agents.agents || []);
  const norm = (s) => String(s || '').toLowerCase();
  const want = norm(ref);
  const hit = list.find(a => a.id === ref || a.id === `fleet:${ref}` || norm(a.friendly_name) === want || norm(a.id).includes(want));
  return hit ? hit.id : ref;
}

// ---- shadow repo over HTTP ----
async function api(pathQuery) {
  const headers = TOKEN ? { Authorization: `Bearer ${TOKEN}` } : {};
  const res = await fetch(`${SERVER}${pathQuery}`, { headers, signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error(`${pathQuery} -> ${res.status}`);
  return res.json();
}
async function shadowLog(doc) {
  const j = await api(`/api/projects/${encodeURIComponent(doc)}/shadow/log`);
  return (j.commits || []).map(c => ({ hash: c.hash, ms: new Date(c.timestamp).getTime() }))
    .sort((a, b) => a.ms - b.ms); // ascending
}
// Keep only the prose-source sections of a unified git diff (.tex/.md);
// drop figures, PDFs, and other binaries.
const TEXT_EXT = /\.(tex|md|markdown|txt)$/i;
function textOnly(diff) {
  if (!diff) return '';
  const parts = diff.split(/(?=^diff --git )/m);
  return parts.filter(p => {
    const m = /^diff --git a\/(\S+) b\/(\S+)/.exec(p);
    if (!m) return false;
    return TEXT_EXT.test(m[1]) || TEXT_EXT.test(m[2]);
  }).join('');
}
async function shadowDiff(doc, ref1, ref2) {
  const j = await api(`/api/projects/${encodeURIComponent(doc)}/history/shadow/diff?ref1=${ref1}&ref2=${ref2}`);
  return textOnly(j.diff || '');
}

function main() { return run().catch(e => die(e.stack || e.message)); }

async function run() {
  const a = parseArgs(process.argv.slice(2));
  if (!a.agent || a.agent === true) die('usage: drill-log.mjs --agent <name|id> --doc <project> [--since 2h] [--until now] [--out f.md]');
  if (!a.doc || a.doc === true) die('--doc <project> is required (the tlda project name, e.g. "bregman") — it is the shadow-repo source for edits');
  const now = Date.now();
  const start = resolveTime(a.since, now);
  const end = resolveTime(a.until, now);
  const startMs = start ? new Date(start).getTime() : -Infinity;
  const endMs = end ? new Date(end).getTime() : Infinity;

  await wsConnect();
  const agentId = await resolveAgent(a.agent);

  // chat/activity spine
  const evParams = { type: 'store-events', agent: agentId, limit: 10000 };
  if (start) evParams.since = start;
  if (end) evParams.until = end;
  const evData = await wsCall(evParams) || {};
  const KEEP = new Set(['chat', 'delegate', 'task_done']);
  const events = (evData.events || [])
    .filter(e => KEEP.has(e.type))
    .map(e => ({ ms: new Date(e.timestamp).getTime(), type: e.type, from: e.from, to: e.to, text: e.text || e.message || '' }))
    .filter(e => e.ms >= startMs && e.ms <= endMs)
    .sort((x, y) => x.ms - y.ms);
  try { ws.close(); } catch {}

  // shadow commits in window
  const commits = (await shadowLog(a.doc)).filter(c => c.ms >= startMs && c.ms <= endMs);
  const atOrBefore = (ms) => {
    let lo = 0, hi = commits.length - 1, ans = -1;
    while (lo <= hi) { const mid = (lo + hi) >> 1; if (commits[mid].ms <= ms) { ans = mid; lo = mid + 1; } else hi = mid - 1; }
    return ans; // index or -1
  };

  // ---- interleave: for each turn, emit the edits that landed since the previous turn ----
  const out = [];
  out.push(`# Interaction log — ${short(agentId)} on \`${a.doc}\``);
  out.push(`# window: ${start || 'start'} … ${end || 'now'}  |  ${events.length} turns, ${commits.length} shadow commits`);
  out.push(`# covers: chat + paper-scope edits (main tex, \\input'd files, input_scratch'd content).`);
  out.push(`# NOT covered: loose drafting in scratch files before they're input_scratch'd into the paper —`);
  out.push(`#   if the outline took shape off-paper, dig into the project's scratch/ and .scratchinputs/ on disk.`);
  out.push('');

  const cap = (s, n = 14000) => s.length > n ? s.slice(0, n) + `\n… (+${s.length - n} chars of diff truncated)` : s;
  let lastIdx = -1; // last shadow commit already shown

  async function emitEditsUpTo(ms, label) {
    const idx = atOrBefore(ms);
    if (idx > lastIdx && idx >= 0) {
      const ref1 = lastIdx >= 0 ? commits[lastIdx].hash : commits[0].hash;
      const ref2 = commits[idx].hash;
      const span = idx - Math.max(lastIdx, 0);
      if (ref1 !== ref2) {
        let diff = '';
        try { diff = await shadowDiff(a.doc, ref1, ref2); } catch (e) { diff = `(diff ${ref1}..${ref2} failed: ${e.message})`; }
        if (diff.trim()) {
          out.push(`### ✎ edits ${label} — \`${ref1}\`…\`${ref2}\` (${span} commit${span === 1 ? '' : 's'})`);
          out.push('```diff');
          out.push(cap(diff.trimEnd()));
          out.push('```');
          out.push('');
        }
      }
      lastIdx = idx;
    }
  }

  for (const e of events) {
    const t = new Date(e.ms).toISOString().replace('T', ' ').replace(/\.\d+Z$/, 'Z');
    await emitEditsUpTo(e.ms, `before this turn`);
    if (e.type === 'chat') {
      out.push(`### [${t}] ${short(e.from)}${e.to ? ` → ${short(e.to)}` : ''}`);
    } else if (e.type === 'delegate') {
      out.push(`### [${t}] ${short(e.from)} → ${short(e.to)}  (delegate)`);
    } else if (e.type === 'task_done') {
      out.push(`### [${t}] task_done — ${short(e.from)}`);
    }
    if (e.text.trim()) out.push(e.text.trim());
    out.push('');
  }
  // trailing edits after the last turn
  if (commits.length) await emitEditsUpTo(commits[commits.length - 1].ms, `after last turn`);

  if (events.length === 0 && commits.length === 0) out.push('_(no chat or edits in window)_');

  const doc = out.join('\n');
  if (a.out && a.out !== true) { writeFileSync(a.out, doc); console.error(`wrote ${a.out} (${doc.length} chars)`); }
  else { process.stdout.write(doc); }
  process.exit(0);
}

main();
