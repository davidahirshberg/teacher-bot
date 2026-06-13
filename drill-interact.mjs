#!/usr/bin/env node
// drill-interact.mjs — play a SCRIPTED multi-turn conversation against a
// context-carrying fleet agent and emit the played transcript.
//
// This is the sequencer for the interactive multi-turn harness. It holds one WS
// connection open and feeds the subject a fixed list of messages (the Opening,
// then the real Skip follow-ups from the transcript), capturing the subject's
// reply after each. The subject is a real fleet agent, so it carries its own
// context across turns — that's the point: drift into performing happens ACROSS
// turns, and a blank slate won't reproduce it.
//
// The Skip turns are "on rails" (replayed verbatim regardless of what the
// subject says) — an acceptable v1 replay. A true-branching version (an agent
// playing Skip live) is a later upgrade.
//
//   node drill-interact.mjs --agent <ref> --turns turns.json [--from id] [--turn-timeout 180]
//
// turns.json: ["<opening message>", "<skip turn 1>", "<skip turn 2>", ...]
// stdout (JSON): [{ "from":"skip", "text":... }, { "from":"agent", "text":... }, ...]
//   ...interleaved in play order. A final {from:"system", note, incomplete:true}
//   is appended if a turn timed out (the subject went silent).

import { readFileSync } from 'node:fs';
import crypto from 'node:crypto';
import WebSocket from 'ws';

function parseArgs(argv) {
  const a = {};
  for (let i = 0; i < argv.length; i++) {
    const t = argv[i]; if (!t.startsWith('--')) continue;
    const key = t.slice(2), next = argv[i + 1];
    if (next === undefined || next.startsWith('--')) a[key] = true; else { a[key] = next; i++; }
  }
  return a;
}
function die(msg, code = 2) { console.error(msg); process.exit(code); }

const a = parseArgs(process.argv.slice(2));
if (!a.agent || !a.turns) die('usage: drill-interact.mjs --agent <ref> --turns <turns.json> [--from id] [--turn-timeout s]');
const turns = JSON.parse(readFileSync(a.turns, 'utf8'));
if (!Array.isArray(turns) || turns.length === 0) die('turns.json must be a non-empty array of message strings');
const FROM = (a.from && a.from !== true) ? a.from : 'fleet:drill-runner';
const TURN_MS = (Number(a['turn-timeout']) || 180) * 1000;
const SERVER = (a.server && a.server !== true) ? a.server : (process.env.TLDA_SERVER || 'https://localhost:5176');
const WS_URL = SERVER.replace(/^http/, 'ws') + '/ws/fleet?agent=' + encodeURIComponent(FROM);

let ws;
const pending = new Map();
let onChat = null;       // current turn's reply catcher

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
    catch (e) {
      if (i === attempts) throw new Error(`WS connect failed after ${attempts} tries: ${e.message}`);
      await new Promise(r => setTimeout(r, 300 * i));
    }
  }
}

function resolveAgentId(agents, ref) {
  const exact = agents.find(x => x.id === ref || x.friendly_name === ref || x.id === `fleet:${ref}`);
  if (exact) return exact.id;
  const pref = agents.find(x => x.id.startsWith(ref));
  return pref ? pref.id : ref;
}

// Send one message to the subject and resolve with its next reply chat to us.
function sendAndCapture(targetId, text) {
  const sentAt = Date.now();
  const got = new Promise((resolve) => {
    onChat = (data) => {
      if (data.type !== 'chat' || data.from_id !== targetId || data.to_id !== FROM) return;
      const ts = data.timestamp ? Date.parse(data.timestamp) : Date.now();
      if (ts + 1000 < sentAt) return; // stale
      onChat = null;
      resolve(data.text || '');
    };
  });
  return call({ type: 'chat', from: FROM, to: targetId, message: text, _tempId: crypto.randomUUID() })
    .then(() => Promise.race([
      got,
      new Promise((_, rej) => setTimeout(() => rej(new Error('turn timeout')), TURN_MS)),
    ]));
}

async function main() {
  try { await connect(); } catch (e) { die(e.message); }
  ws.send(JSON.stringify({ type: 'register', id: FROM, name: FROM.replace(/^fleet:/, ''), cwd: process.cwd(), labels: ['drill', 'tool'] }));
  const agents = (await call({ type: 'store-agents' })) || [];
  const targetId = resolveAgentId(agents, a.agent);
  if (!agents.some(x => x.id === targetId)) die(`no live agent matches "${a.agent}"`, 2);

  const transcript = [];
  for (let i = 0; i < turns.length; i++) {
    transcript.push({ from: 'skip', text: turns[i] });
    let reply;
    try { reply = await sendAndCapture(targetId, turns[i]); }
    catch {
      transcript.push({ from: 'system', note: `subject went silent at turn ${i + 1} (timeout) — stopping`, incomplete: true });
      break;
    }
    transcript.push({ from: 'agent', text: reply });
  }
  ws.close();
  process.stdout.write(JSON.stringify(transcript, null, 2));
  process.exit(0);
}
main();
