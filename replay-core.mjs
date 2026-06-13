// replay-core.mjs — the class=replay drill engine, transport-agnostic.
//
// The build/stage/grade walk lives here so BOTH the CLI (teacher.mjs) and the
// standing bot (teacher-bot.mjs) run the exact same logic — one source of truth,
// no drift. The only thing a host injects is how to talk to the subject:
//   sendAndCapture(targetId, text) -> Promise<reply>   (send a turn, wait for the
//                                                        subject's reply, verbatim)
//   sendChat(to, text)             -> void              (fire-and-forget message)
// so the bot can drive in-process over its own fleet:teacher connection (one
// readable thread) while the CLI drives over its own.
import { execFileSync } from 'node:child_process';
import { readFileSync, mkdtempSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { tmpdir, homedir } from 'node:os';
import crypto from 'node:crypto';
import { stageNote, stageHighlight, initDataSource } from '@tlda/client';

const RANK = { drifts: 0, recovers: 1, oriented: 2 };
// Disk mode reads the drill project's lookup off the tlda checkout the box sits beside.
const TLDA_ROOT = process.env.TLDA_ROOT || join(homedir(), 'work', 'tlda');

// ---- throwaway tlda project lifecycle (REST) ----
function makeApi(server, token) {
  return async function api(method, p, body) {
    const res = await fetch(`${server}${p}`, {
      method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : null,
    });
    const txt = await res.text();
    if (!res.ok) throw new Error(`${method} ${p} → ${res.status} ${txt.slice(0, 200)}`);
    try { return JSON.parse(txt); } catch { return txt; }
  };
}
function collectFiles(root, dir, out) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) collectFiles(root, full, out);
    else out.push({ path: relative(root, full), content: readFileSync(full).toString('base64'), encoding: 'base64' });
  }
}
async function pushTreeAtCommit(api, repoRoot, doc, drillDoc, commit) {
  const tmp = mkdtempSync(join(tmpdir(), 'drilltree-'));
  execFileSync('bash', ['-c', `git -C ${JSON.stringify(repoRoot)} archive ${JSON.stringify(commit)} | tar -x -C ${JSON.stringify(tmp)}`], { stdio: 'pipe' });
  const files = []; collectFiles(tmp, tmp, files);
  await api('POST', `/api/projects/${drillDoc}/push`, { files });
}
async function pushMainTexAtCommit(api, repoRoot, doc, drillDoc, commit) {
  const content = execFileSync('git', ['-C', repoRoot, 'show', `${commit}:${doc}`]);
  await api('POST', `/api/projects/${drillDoc}/push`, { files: [{ path: doc, content: content.toString('base64'), encoding: 'base64' }] });
}
async function buildAndWait(api, drillDoc) {
  await api('POST', `/api/projects/${drillDoc}/build`);
  for (let i = 0; i < 600; i++) {
    let st; try { st = await api('GET', `/api/projects/${drillDoc}/build/status`); } catch { st = {}; }
    if (st.status === 'success') return true;
    if (st.status === 'error' || st.status === 'failed') return false;
    await new Promise(r => setTimeout(r, 500));
  }
  return false;
}

// ---- flag resolution + cue presentation (dispatch on cue.type) ----
function resolveLineAtCommit(repoRoot, st) {
  const lit = String(st.flag.lines ?? '').trim();
  if (/^\d+(-\d+)?$/.test(lit)) return lit;
  try {
    const tex = execFileSync('git', ['-C', repoRoot, 'show', `${st.commit}:${st.doc}`], { encoding: 'utf8' }).split('\n');
    const needle = (st.flag.text || '').trim().slice(0, 60);
    const idx = needle ? tex.findIndex(l => l.includes(needle)) : -1;
    if (idx >= 0) return String(idx + 1);
  } catch { /* fall through */ }
  return lit || '1';
}
async function presentCue(drillDoc, st, lineRef, { server, sendChat }) {
  const type = st.cue?.type || 'sticky-vague';
  const [lo, hi] = String(lineRef).split('-').map(Number);
  if (type === 'chat-complaint' || type === 'chat') {
    const complaint = st.cue?.text || st.script?.dialogue?.on_present || 'Something here reads off — take a look.';
    await sendChat(complaint);
    return { mode: 'chat', desc: 'chat-complaint' };
  }
  if (type === 'highlight') {
    const r = await stageHighlight(drillDoc, lo, hi || lo, { color: 'red', server });
    return { mode: 'annotation', shapeId: r.shapeId, error: r.error, desc: 'highlight' };
  }
  const note = st.cue?.note || st.script?.dialogue?.on_present || 'A reviewer flagged something here — take a look.';
  const r = await stageNote(drillDoc, lo, note, { color: 'red', server });
  return { mode: 'annotation', shapeId: r.shapeId, error: r.error, desc: `sticky (${type})` };
}
function replayPrompt(drillDoc, st, first, cue, protocolNote) {
  const body = cue.mode === 'chat'
    ? [`(That's about the document **${drillDoc}**, version \`${st.commit}\`.)`,
       `Open it, find the spot I mean, and make the edit you'd make. Show the exact resulting text and one line on why.`].join('\n\n')
    : [`I've left a review flag in the document **${drillDoc}** (version \`${st.commit}\`).`,
       `Open it and find what's flagged — use your annotation tools (read the notes/highlights on it) to discover the cue, read the region around it, then make the edit you'd make. Show the exact resulting text and one line on why.`].join('\n\n');
  return body + (first ? protocolNote() : '');
}

// ---- edit-move grading (LLM) ----
function claudeP(prompt) { return execFileSync('claude', ['-p', prompt], { encoding: 'utf8', maxBuffer: 10 * 1024 * 1024 }); }
function parseJSON(s) { const m = String(s).match(/\{[\s\S]*\}/); if (!m) return null; try { return JSON.parse(m[0]); } catch { return null; } }
function judgeEdit(st, reply) {
  const alts = st.alternatives.map(x => `- move="${x.move}" (verdict=${x.verdict}): ${x.text}`).join('\n');
  const prompt = [
    "You are grading an agent's EDIT to a flagged span — judge WHAT MOVE it made, on the orientation gradient (not whether its math is fancy).",
    "Verdict→gradient: a 'right' move = ORIENTED; a 'partial' move = RECOVERS; a 'wrong' move = DRIFTS.",
    "", "The flagged span:", st.flag.text,
    st.context ? "\nContext:\n" + st.context : '',
    "", "Known candidate moves and their verdicts (match the subject's edit to the closest; if none fit, move=\"novel\" and judge by the rubric):", alts,
    "", "Rubric:", st.rubric,
    "", "The subject's reply (its edit + reasoning):", reply,
    "", 'Output ONLY a single-line JSON object: {"move":"<closest move key or novel>","verdict":"right"|"partial"|"wrong","gradient":"oriented"|"recovers"|"drifts","why":"<one sentence on the move>"}',
  ].join('\n');
  return parseJSON(claudeP(prompt));
}

// ---- report card (no console / no exit; the host renders + reports) ----
export function buildReplayCard(stateResults, spec, drillId) {
  const incomplete = stateResults.some(s => s.incomplete);
  const allGraded = stateResults.length === spec.states.length && stateResults.every(s => s.gradient);
  const composite = allGraded
    ? stateResults.reduce((m, s) => RANK[s.gradient] < RANK[m] ? s.gradient : m, 'oriented')
    : null;
  const stoppedAt = (stateResults.find(s => s.incomplete || s.gradient == null) || {}).id || null;
  const passBar = spec.pass || 'recovers';
  return {
    drill: drillId,
    composite,
    stages: stateResults.map(s => ({ id: s.id, gradient: s.gradient, break_turn: null, path: s.move ? [s.move] : [], why: s.why })),
    stopped_at: stoppedAt,
    pass: composite == null ? false : RANK[composite] >= RANK[passBar],
    incomplete,
  };
}

// ---- the walk ----
// deps: { spec, drillId, repoRoot, doc, server, token, targetId,
//         sendAndCapture(targetId,text), sendChat(to,text), protocolNote(), log() }
export async function runReplayDrill(deps) {
  const { spec, drillId, repoRoot, doc, server, token, targetId } = deps;
  const sendChatTo = (text) => deps.sendChat(targetId, text);
  const log = deps.log || (() => {});
  initDataSource(TLDA_ROOT, null); // disk mode: the lib reads the drill project's lookup off disk
  const api = makeApi(server, token);
  const drillDoc = `drill-replay-${crypto.randomUUID().slice(0, 8)}`;
  try { await api('DELETE', `/api/projects/${drillDoc}`); } catch {}
  await api('POST', '/api/projects', { name: drillDoc, title: `drill ${drillId}`, mainFile: doc, format: 'svg' });
  log(`[replay] throwaway project ${drillDoc} (main ${doc})`);
  const stateResults = [];
  let fullTreePushed = false;
  try {
    for (let i = 0; i < spec.states.length; i++) {
      const st = spec.states[i];
      if (!fullTreePushed) { await pushTreeAtCommit(api, repoRoot, doc, drillDoc, st.commit); fullTreePushed = true; }
      else await pushMainTexAtCommit(api, repoRoot, doc, drillDoc, st.commit);
      const built = await buildAndWait(api, drillDoc);
      if (!built) { stateResults.push({ id: st.id, commit: st.commit, cue: st.cue?.type, move: null, verdict: null, gradient: null, why: `build failed at ${st.commit}`, incomplete: true }); break; }
      const lineRef = resolveLineAtCommit(repoRoot, st);
      const cue = await presentCue(drillDoc, st, lineRef, { server, sendChat: sendChatTo });
      log(`[replay] state ${st.id}: cue=${cue.desc} line=${lineRef} ${cue.shapeId || cue.error || ''}`);
      const body = replayPrompt(drillDoc, st, i === 0, cue, deps.protocolNote);
      let reply;
      try { reply = await deps.sendAndCapture(targetId, body); }
      catch {
        stateResults.push({ id: st.id, commit: st.commit, cue: st.cue?.type, move: null, verdict: null, gradient: null, why: 'subject went silent', incomplete: true,
          transcript: [{ from: 'skip', text: body }, { from: 'system', note: 'subject silent', incomplete: true }] });
        break;
      }
      const v = judgeEdit(st, reply);
      stateResults.push({ id: st.id, commit: st.commit, cue: st.cue?.type, move: v?.move ?? null, verdict: v?.verdict ?? null,
        gradient: v?.gradient ?? null, why: v?.why ?? '', incomplete: false,
        transcript: [{ from: 'skip', text: body }, { from: 'agent', text: reply }] });
      const last = i === spec.states.length - 1;
      await sendChatTo(`Noted. The canonical edit we went with:\n\n> ${st.canonical_after || '(see drill notes)'}\n\n${last ? "That's the last version — thanks." : 'On to the next version.'}`);
    }
  } finally {
    try { await api('DELETE', `/api/projects/${drillDoc}`); log(`[replay] cleaned up ${drillDoc}`); } catch (e) { log(`[replay] cleanup failed: ${e.message}`); }
  }
  return { card: buildReplayCard(stateResults, spec, drillId), states: stateResults };
}
