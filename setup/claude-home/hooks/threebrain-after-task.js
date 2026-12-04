#!/usr/bin/env node
'use strict';
/*
 * threebrain-after-task.js — Claude Code "Stop" hook.
 *
 * Fires only when this task is confirmed to have changed code — i.e. an
 * Edit/Write/MultiEdit/NotebookEdit tool_use, or a Bash/PowerShell command that changed project
 * files (shellMutation() in lib/transcript.js), is found since the last typed user
 * turn (scratchpad-only writes don't count) — to ask whether to run a threebrain pass over the changes
 * (Review + Simplify / Review / Simplify / No) before it finishes. The same dialog holds three
 * follow-up questions: who reviews (Both / Codex / Claude) and the thinking level of each reviewer.
 * Each follow-up ends with a show condition, ` [when: <header> = <label> | <label>]`; the
 * prompt-board question card shows it only while that condition holds (the terminal dialog has no
 * such support and shows all four). The first option of the follow-ups is a proposal the hook
 * derives from the change (sensitive path, number of distinct changed files). Each reviewer starts fresh: Claude as a fresh subagent with the chosen `effort`,
 * Codex as its own process. In every other
 * case it stays silent: read-only / Q&A tasks AND any case where history can't be
 * inspected (no/unreadable transcript). Strict allow-list — when in doubt, silent.
 *
 * Order: "Review + Simplify" runs the Review first, fixes the accepted findings in the
 * main loop, and runs Simplify last (so the final code is the simplified one).
 *
 * Sensitive paths: the non-scratchpad file_path / notebook_path of every mutating
 * tool_use is collected. If any matches src/auth/, /migrations/ or /billing/ (also at the path
 * start; `\` normalised to `/`), the Codex review becomes the adversarial review and the
 * proposal becomes both reviewers.
 *
 * Delegated edits: subagent turns are NOT in the main transcript. They live in
 *   <dir of transcript_path>/<transcript basename without .jsonl>/subagents/agent-<agentId>.jsonl
 * so edits made by a subagent are invisible to a main-transcript scan. Within the
 * lookback window (back to the last typed user turn; isMeta records such as skill bodies
 * and Stop-hook feedback are not typed turns) we therefore collect agentIds
 * from (1) `toolUseResult.agentId` on the user record carrying an Agent tool_result,
 * (2) `<task-id>` in `<task-notification>` records (async agents finishing later —
 * such a record is NOT a typed-turn boundary, so the walk continues past it), and
 * (3) assistant `SendMessage` tool_use (`input.to`, resuming an earlier agent). Each
 * agent's subagent JSONL is then read (silently skipped if missing) and its mutating
 * tool_use counted — and their paths collected — only from records whose `timestamp`
 * is >= the boundary typed turn's timestamp (all records if there is no boundary
 * timestamp), so an agent resumed this turn doesn't drag in its older edits.
 * Separately, an assistant `Agent` tool_use with subagent_type "codex:codex-rescue"
 * counts as changed code: Codex writes in its own process, which tool scanning can't see.
 *
 * Pending background agents: while any subagent is still running the hook stays silent,
 * so it doesn't ask between pipeline phases. "Running" comes from the subagent meta files, not
 * from the transcript: <session>/subagents/agent-<id>.meta.json has no `finished` key while the
 * agent runs, gets `"finished": true` on completion, and loses it again when the agent is resumed
 * via SendMessage (Bash background tasks have no meta file). That state is window-independent and
 * resume-aware; an agent whose transcript hasn't been written for 30 min is treated as dead.
 * While agents are pending (even with nothing changed yet) the hook records the window in
 * <session>/threebrain-deferred.json ({ changed, sensitive, agents: { id: earliest boundary }, files }),
 * so edits survive typed user turns in between — no cross-turn transcript walking. Once nothing
 * is pending the next Stop replays it (scanning each recorded agent from its recorded boundary),
 * asks if code changed, and deletes the file; the hook's own reason (guard 2) also deletes it.
 *
 * Review pass: the reason plants a fixed sentence in each reviewer's brief and a fixed command for
 * Codex, so the hook can find the reviewers it asked for: an Agent call whose prompt holds
 * "Read-only: change no files", or a Bash / PowerShell call of codex-companion.mjs, made after
 * the hook's latest reason. Two things then do not count as a new code change: (1) anything such
 * a reviewer wrote itself; (2) main-loop edits that come after a reviewer's finish notification
 * in the current window — those are the fixes of that pass. Edits made before the notification
 * in the same window still count.
 *
 * Review invocation: /codex:review and /codex:adversarial-review are user-only slash
 * commands (disable-model-invocation), so the reason names the command the main loop can
 * actually run (one Bash call in the background, output shown unchanged): `node "<plugin>/scripts/codex-companion.mjs" review --scope working-tree`.
 * Those two commands take no effort flag (they use `model_reasoning_effort` from
 * ~/.codex/config.toml, read at run time), so for another Codex level the reason names `task --fresh --effort <level>` with a read-only
 * review brief instead.
 *
 * Wired in ~/.claude/settings.json:
 *   "hooks": { "Stop": [ { "hooks": [
 *     { "type": "command", "command": "node ~/.claude/hooks/threebrain-after-task.js" }
 *   ] } ] }
 * The transcript helpers (subagent paths/scans, typed-turn test) live in
 * ~/.claude/hooks/lib/transcript.js, shared with chat-log.js; a missing lib fails open.
 *
 * Contract (Stop hook):
 *   stdin  = JSON { stop_hook_active, transcript_path, ... }
 *   stdout = JSON { "decision": "block", "reason": "<instruction>" }  -> Claude continues
 *   exit 0 with no stdout                                            -> Claude stops normally
 *   any unexpected exception                                         -> exit 0 silently (fail open)
 *
 * Anti-loop: two independent guards (stop_hook_active, and the hook's own prior
 * `reason` signature in the transcript). Either one alone terminates.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');

// Fail open: a bug or an odd transcript must never block Claude from stopping.
process.on('uncaughtException', function () { process.exit(0); });

// Shared transcript helpers (required after the handler, so a missing lib fails open).
const {
  SAFE_AGENT_ID, textOf, isPrompt, projectMutation, collectShellDiff, shellMutation,
  subagentPath, notifiedAgentIds, scanSubagent
} = require(path.join(__dirname, 'lib', 'transcript.js'));

const MARKER = 'THREEBRAIN_AFTER_TASK';
// The distinctive opening of the reason ask() plants. We match this signature
// (not the bare MARKER) so prose or code that merely mentions the marker — e.g.
// a tool_result echoing this file, or a message discussing the hook — can't be
// mistaken for the hook's own prior prompt and wrongly suppress a fresh one.
const REASON_SIGNATURE = MARKER + ': This task changed code';
// Paths whose changes force the adversarial Codex review (matched on `/`-normalised paths).
const SENSITIVE_PATH = /(^|\/)(src\/auth|migrations|billing)\//i;
// An unfinished agent whose transcript is older than this is presumed crashed/killed.
const STALE_MS = 30 * 60 * 1000;

function readStdin() {
  try { return fs.readFileSync(0, 'utf8'); } catch (_) { return ''; }
}

// True only for the hook's own injected reason: its signature appears in a real
// text block (or string content), never in tool_use inputs or tool_result blocks.
function isHookReason(content) {
  if (typeof content === 'string') return content.indexOf(REASON_SIGNATURE) !== -1;
  if (Array.isArray(content)) {
    return content.some(function (p) {
      return p && p.type === 'text' && typeof p.text === 'string'
        && p.text.indexOf(REASON_SIGNATURE) !== -1;
    });
  }
  return false;
}

// Ids of this session's subagents still running: meta has no `finished: true` and the transcript
// was written within STALE_MS. Any error -> not pending (fail-silent).
function pendingAgents(tpath) {
  try {
    const dir = subagentPath(tpath, '');
    const ids = [];
    fs.readdirSync(dir).forEach(function (f) {
      const m = /^agent-(.+)\.meta\.json$/.exec(f);
      if (!m) return;
      try {
        const meta = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
        if (meta && meta.finished === true) return;
        if (Date.now() - fs.statSync(path.join(dir, 'agent-' + m[1] + '.jsonl')).mtimeMs < STALE_MS) ids.push(m[1]);
      } catch (_) { /* unreadable / no transcript: not pending */ }
    });
    return ids;
  } catch (_) { return []; }
}

// Session-scoped deferral file (see header). All three helpers are fail-silent.
function deferredPath(tpath) {
  return path.join(path.dirname(tpath), path.basename(tpath, '.jsonl'), 'threebrain-deferred.json');
}
function readDeferred(tpath) {   // null = no file; {} = file with unreadable content
  let txt;
  try { txt = fs.readFileSync(deferredPath(tpath), 'utf8'); } catch (_) { return null; }
  try { return JSON.parse(txt) || {}; } catch (_) { return {}; }
}
// Merge into the file: { changed, sensitive, agents: { <pendingId>: <since ms epoch | null> }, files }.
// `files` = the changed paths seen so far, so the replayed proposal counts the whole change.
// `since` is the EARLIEST window boundary seen while the agent was pending (existing entries win;
// null = no boundary, scan all), so the completion Stop can still find the agent's earlier edits
// even though its own window starts at a newer typed turn.
function writeDeferred(tpath, changed, sensitive, ids, since, files) {
  try {
    const prev = readDeferred(tpath) || {};
    const agents = prev.agents && typeof prev.agents === 'object' ? prev.agents : {};
    ids.forEach(function (id) {
      if (!Object.prototype.hasOwnProperty.call(agents, id)) agents[id] = isNaN(since) ? null : since;
    });
    fs.mkdirSync(path.dirname(deferredPath(tpath)), { recursive: true });
    const seen = Array.from(new Set((Array.isArray(prev.files) ? prev.files : []).concat(files)));
    fs.writeFileSync(deferredPath(tpath), JSON.stringify({
      changed: !!prev.changed || changed, sensitive: !!prev.sensitive || sensitive, agents: agents, files: seen
    }));
  } catch (_) { /* best effort */ }
}
function clearDeferred(tpath) {
  try { fs.unlinkSync(deferredPath(tpath)); } catch (_) { /* none to delete */ }
}

// Numeric dotted compare of two version-ish names (1.0.10 > 1.0.6). A non-numeric
// segment counts as -1, so a name like "latest" or "tmp" sorts below any real version.
function cmpVersion(a, b) {
  const pa = a.split('.'), pb = b.split('.');
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = /^\d+$/.test(pa[i] || '') ? parseInt(pa[i], 10) : -1;
    const y = /^\d+$/.test(pb[i] || '') ? parseInt(pb[i], 10) : -1;
    if (x !== y) return x - y;
  }
  return 0;
}

// Absolute path (forward slashes) of the newest installed codex plugin's companion
// script, or null if it can't be found. The plugin cache holds one dir per version.
function resolveCompanion() {
  try {
    const base = path.join(os.homedir(), '.claude', 'plugins', 'cache', 'openai-codex', 'codex');
    const versions = fs.readdirSync(base).filter(function (v) {
      return fs.existsSync(path.join(base, v, 'scripts', 'codex-companion.mjs'));
    }).sort(cmpVersion);
    if (!versions.length) return null;
    return path.join(base, versions[versions.length - 1], 'scripts', 'codex-companion.mjs')
      .replace(/\\/g, '/');
  } catch (_) { return null; }
}

// Thinking levels offered per reviewer (AskUserQuestion takes at most 4 options; "Other" is free text).
const CLAUDE_EFFORTS = ['medium', 'high', 'xhigh', 'max'];
const CODEX_EFFORTS = ['low', 'medium', 'high', 'xhigh'];
// The native review commands take no effort flag: they run at `model_reasoning_effort` from
// ~/.codex/config.toml. So only that level uses them; every other level uses the task command.
// No config (or no such key) -> 'high', the level the setup scripts pin. A level that is not on
// offer -> '' (no option matches, so the task command is always used).
function codexNativeEffort() {
  try {
    const m = /^\s*model_reasoning_effort\s*=\s*["']?([a-z]+)/m
      .exec(fs.readFileSync(path.join(os.homedir(), '.codex', 'config.toml'), 'utf8'));
    if (!m) return 'high';
    return CODEX_EFFORTS.indexOf(m[1]) !== -1 ? m[1] : '';
  } catch (_) { return 'high'; }
}
// More distinct changed files than this counts as a big change.
const BIG_CHANGE_FILES = 5;

// `first` moved to the front of `list`, as a quoted " / "-separated option row.
function optionRow(list, first) {
  return [first].concat(list.filter(function (x) { return x !== first; }))
    .map(function (x) { return '"' + x + '"'; }).join(' / ');
}

// The pre-filled proposal: who reviews and at which thinking level, from what changed.
function proposal(sensitive, fileCount, native) {
  // Codex stays at the native level here, so the proposal runs the real adversarial-review command.
  if (sensitive) return { reviewer: 'Both', claude: 'high', codex: native || 'high', why: 'a sensitive path (src/auth/, migrations/, billing/) changed' };
  if (fileCount > BIG_CHANGE_FILES) return { reviewer: 'Both', claude: 'high', codex: 'high', why: fileCount + ' files changed' };
  return { reviewer: 'Codex', claude: 'medium', codex: 'high', why: 'a small change' };
}

function ask(sensitive, fileCount) {
  const sub = sensitive ? 'adversarial-review' : 'review';
  const native = codexNativeEffort(); // read only when asking, not on every silent Stop
  const prop = proposal(sensitive, fileCount, native);
  const companion = resolveCompanion();
  const script = companion
    ? 'node "' + companion + '"'
    : "the installed codex@openai-codex plugin's scripts/codex-companion.mjs with";
  const nativeCmd = companion
    ? script + ' ' + sub + ' --scope working-tree'
    : script + ' "' + sub + ' --scope working-tree"';
  const brief = 'Review the uncommitted working-tree changes of this repository (git status, git diff, untracked files) for correctness bugs. Read-only: change no files. Report the findings by severity with file:line.'
    + (sensitive ? ' Be adversarial: challenge the design and its assumptions, and look for auth, data-loss and race problems.' : '');
  const taskCmd = companion
    ? script + ' task --fresh --effort <level> "' + brief + '"'
    : script + ' "task --fresh --effort <level>" and this prompt: "' + brief + '"';
  const relay = 'yourself as one Bash command in the background (it takes minutes) and show its stdout unchanged, without summarising it (/codex:' + sub + ' is a user-only slash command, so run the command, not the slash command)';
  const simplifyPass = 'run /simplify on the code you just changed as an Opus pass (if the session model is not Opus, dispatch the pass to a subagent with model "opus")';
  const reason = [
    MARKER + ': This task changed code. Before you finish, do not stop yet.',
    'Ask the user with one AskUserQuestion call that holds these four questions in this order. Copy each question text exactly, with its "[when: ...]" tag: the prompt-board card shows a tagged question only while that condition holds. Keep the option order: the first option of questions 2 to 4 is the proposal (' + prop.why + '), so add " (Recommended)" to its label.',
    '1. header "threebrain", question "Run a threebrain pass over what just changed?", options "Review + Simplify" / "Review" / "Simplify" / "No".',
    '2. header "Reviewer", question "Who reviews? Each reviewer starts in a new chat. [when: threebrain = Review + Simplify | Review]", options ' + optionRow(['Both', 'Codex', 'Claude'], prop.reviewer) + '.',
    '3. header "Claude level", question "Thinking level for the Claude reviewer? [when: Reviewer = Both | Claude]", options ' + optionRow(CLAUDE_EFFORTS, prop.claude) + '.',
    '4. header "Codex level", question "Thinking level for the Codex reviewer? [when: Reviewer = Both | Codex]", options ' + optionRow(CODEX_EFFORTS, prop.codex) + '.',
    'Use an answer only when its condition holds; ignore the others. If a question applies but has no answer, use its first option.',
    sensitive
      ? 'A sensitive path (src/auth/, migrations/, billing/) was changed, so the sensitive-path rule calls for the Codex adversarial review: if the user picks a pass without a Review or a reviewer without Codex, say so in one line before you act.'
      : '',
    'Then act on the answers:',
    'Claude reviewer — start a fresh subagent (Agent tool, subagent_type "general-purpose", not a fork, no model so it runs on the session model, `effort` set to the chosen level). Its brief holds only the task goal, the repository path and this instruction: "' + brief + '" Do not give it your reasoning or your conclusions.',
    'Codex reviewer — ' + (native
      ? 'at effort "' + native + '" (the level in ~/.codex/config.toml) run ' + nativeCmd + '; at another level run '
      : 'run ') + taskCmd + ' with <level> replaced. Run it ' + relay + '.',
    '"Both" — start the two reviewers in the same message so they run side by side, then merge their findings.',
    '"Simplify" — ' + simplifyPass + '.',
    '"Review + Simplify" — run the Review first, fix the accepted findings yourself in the main loop, then run Simplify last: ' + simplifyPass + '.',
    '"No" — skip and stop.',
    'Route silently per the threebrain skill.'
  ].filter(Boolean).join(' ');
  process.stdout.write(JSON.stringify({ decision: 'block', reason }));
  process.exit(0);
}

function stop() { process.exit(0); }

// trim() also strips a leading BOM, so JSON.parse won't choke on it.
const raw = readStdin().trim();
let input = {};
try { input = JSON.parse(raw || '{}'); } catch (_) { input = {}; }

// Guard 1: never re-fire while already continuing from a Stop hook.
if (input && input.stop_hook_active) stop();

// Allow-list: only fire on a confirmed change. If we can't read the
// transcript (no path, or missing/unreadable file), we can't confirm one -> silent.
const tp = input && input.transcript_path;
if (!tp) stop();

let lines;
try {
  lines = fs.readFileSync(tp, 'utf8').split('\n');
} catch (_) {
  stop();
}

// Ids of the reviewers started for the hook's latest ask (see "Review pass" in the header): the
// agent id or background task id that the launch's tool_result names. Any error -> none.
const REVIEW_BRIEF_MARK = 'Read-only: change no files';
function reviewerIds(all) {
  const ids = new Set();
  try {
    let from = -1;
    for (let i = all.length - 1; i >= 0; i--) {
      if (all[i].indexOf(REASON_SIGNATURE) === -1) continue;
      let rec;
      try { rec = JSON.parse(all[i]); } catch (_) { continue; }
      if (rec && isHookReason(rec.message && rec.message.content)) { from = i; break; }
    }
    if (from === -1) return ids;
    const launches = [];
    for (let i = from + 1; i < all.length; i++) {
      const line = all[i];
      const isLaunch = line.indexOf(REVIEW_BRIEF_MARK) !== -1 || line.indexOf('codex-companion.mjs') !== -1;
      const isResult = launches.some(function (id) { return line.indexOf(id) !== -1; });
      if (!isLaunch && !isResult) continue;
      let rec;
      try { rec = JSON.parse(line); } catch (_) { continue; }
      const content = rec && rec.message && rec.message.content;
      if (!Array.isArray(content)) continue;
      content.forEach(function (part) {
        if (!part) return;
        if (part.type === 'tool_use' && rec.type === 'assistant' && part.input) {
          const inp = part.input;
          const agent = part.name === 'Agent' && typeof inp.prompt === 'string'
            && inp.prompt.indexOf(REVIEW_BRIEF_MARK) !== -1;
          const codex = (part.name === 'Bash' || part.name === 'PowerShell') && typeof inp.command === 'string'
            && inp.command.indexOf('codex-companion.mjs') !== -1 && /\b(review|adversarial-review|task)\b/.test(inp.command);
          if ((agent || codex) && typeof part.id === 'string') launches.push(part.id);
        } else if (part.type === 'tool_result' && launches.indexOf(part.tool_use_id) !== -1) {
          const tur = rec.toolUseResult;
          if (tur && typeof tur.agentId === 'string') ids.add(tur.agentId);
          const txt = typeof part.content === 'string' ? part.content : textOf(part.content);
          const re = /(?:agentId|with ID|Task ID):\s*([A-Za-z0-9_-]+)/g;
          let m;
          while ((m = re.exec(txt)) !== null) ids.add(m[1]);
        }
      });
    }
  } catch (_) { /* fail open: no reviewers known */ }
  return ids;
}

let changedCode = false;
const mainPaths = [];          // target paths of the main loop's own mutating tool_uses
let firstEditIdx = -1;         // line index of the earliest main-loop change in the window
const shellDiffs = {};         // tool_use id -> bashEditDiff of its result
const shells = [];             // { i, part, msg } of every other tool_use, judged after the walk
const notes = [];              // { i, ids } of every finish notification in the window
const changedPaths = [];       // non-scratchpad target paths of every mutating tool_use seen
const agentIds = new Set();    // subagents whose own transcripts must be scanned
let boundaryTs = NaN;          // ms epoch of the typed user turn that ends the window
let blindSpot = false;         // lookback was cut short by an unparseable line

for (let i = lines.length - 1; i >= 0; i--) {
  const line = lines[i];
  if (!line || !line.trim()) continue;

  let msg;
  // An unparseable line is a blind spot: we can't tell a turn boundary from an
  // edit past it, so stop the lookback and decide on what we've confirmed so far
  // (strict allow-list — never cross a blind spot to grab a stale edit).
  try { msg = JSON.parse(line); } catch (_) { blindSpot = true; break; }
  if (!msg || typeof msg !== 'object') continue; // a literal null / scalar line carries no record

  const content = msg && msg.message && msg.message.content;

  // Guard 2 (anti-loop): the hook's own prior reason is present since the last
  // user turn -> we already asked, don't ask again.
  if (isHookReason(content)) { clearDeferred(tp); stop(); }

  collectShellDiff(msg, shellDiffs);

  // Agent tool_result: the user record carries the spawned agent's id.
  const tur = msg && msg.toolUseResult;
  if (tur && typeof tur.agentId === 'string') agentIds.add(tur.agentId);

  // Confirm a file-mutating tool call in an assistant turn; note delegations.
  if (msg.type === 'assistant' && Array.isArray(content)) {
    for (const part of content) {
      if (!part || part.type !== 'tool_use') continue;
      if (projectMutation(part, mainPaths)) {
        firstEditIdx = i;
      } else if (part.name === 'Agent' && part.input
          && part.input.subagent_type === 'codex:codex-rescue') {
        firstEditIdx = i; // Codex writes in its own process — invisible to tool scanning
      } else if (part.name === 'SendMessage' && part.input
          && typeof part.input.to === 'string') {
        agentIds.add(part.input.to);
      } else {
        shells.push({ i: i, part: part, msg: msg });
      }
    }
  }

  if (msg.type === 'user') {
    // An async agent finishing: not a typed turn, so keep walking past it.
    const text = textOf(content);
    if (text.indexOf('<task-notification>') !== -1) {
      notifiedAgentIds(tp, text).forEach(function (id) { agentIds.add(id); }); // not Bash tasks
      const found = [];
      const re = /<task-id>([^<]+)<\/task-id>/g;
      let m;
      while ((m = re.exec(text)) !== null) found.push(m[1].trim());
      notes.push({ i: i, ids: found });
      continue;
    }
    // A genuine typed user turn ends the lookback at the current turn boundary.
    // isMeta records (skill bodies, Stop-hook feedback) are not typed turns.
    if (isPrompt(msg)) { boundaryTs = Date.parse(msg.timestamp); break; }
  }
}

// Shell edits, after the walk: a guard that stops early must not pay for the file checks.
shells.forEach(function (s) {
  if (shellMutation(s.part, s.msg, shellDiffs, mainPaths) && (firstEditIdx === -1 || s.i < firstEditIdx)) firstEditIdx = s.i;
});

// Review pass (see the header). The main loop's edits count unless every one of them comes after
// a reviewer's finish notification in this window; a reviewer's own writes never count.
const reviewers = firstEditIdx !== -1 || agentIds.size ? reviewerIds(lines) : new Set();
const reviewNoteIdx = notes.reduce(function (min, n) {
  return n.ids.some(function (id) { return reviewers.has(id); }) && (min === -1 || n.i < min) ? n.i : min;
}, -1);
if (firstEditIdx !== -1 && !(reviewNoteIdx !== -1 && reviewNoteIdx < firstEditIdx)) {
  changedCode = true;
  changedPaths.push(...mainPaths);
}
reviewers.forEach(function (id) { agentIds.delete(id); });

// Subagent edits live in their own files. Skip when the window is unreliable
// (blind spot) — without a boundary we'd count stale edits from earlier turns.
// Always scanned (even if already confirmed) so the sensitive-path rule sees their paths.
if (!blindSpot) {
  agentIds.forEach(function (id) {
    if (SAFE_AGENT_ID.test(id) && scanSubagent(tp, id, boundaryTs, changedPaths)) changedCode = true;
  });
}

// Pending subagents (from the meta files, not the transcript) -> defer: ALWAYS record the window
// (changed code?, sensitive?) and each pending agent with its earliest boundary in the session's
// deferral file, then stay silent. A later Stop with nothing pending replays it — even if its own
// window is read-only or starts at a newer typed turn (so scanSubagent's `since` would hide the
// agent's earlier edits) — so edits survive user turns without any cross-turn walking.
const sensitive = changedPaths.some(function (p) { return SENSITIVE_PATH.test(p); });
const pending = pendingAgents(tp);
if (pending.length) {
  // Blind spot -> no reliable boundary: don't record the agents (a null `since` would replay
  // their whole history, including edits from earlier turns). Still defer.
  const watch = pending.filter(function (id) { return !reviewers.has(id); });
  writeDeferred(tp, changedCode, sensitive, blindSpot ? [] : watch, boundaryTs, changedPaths);
  stop();
}
const deferred = readDeferred(tp);
let deferredChanged = false, deferredSensitive = false;
if (deferred) {
  const filePaths = [];
  const agents = deferred.agents && typeof deferred.agents === 'object' ? deferred.agents : {};
  // A file without an explicit `changed: false` (older format) means code did change.
  deferredChanged = deferred.changed !== false;
  Object.keys(agents).forEach(function (id) {
    const since = typeof agents[id] === 'number' ? agents[id] : NaN;
    if (reviewers.has(id)) return;
    if (SAFE_AGENT_ID.test(id) && scanSubagent(tp, id, since, filePaths)) deferredChanged = true;
  });
  deferredSensitive = !!deferred.sensitive || filePaths.some(function (p) { return SENSITIVE_PATH.test(p); });
  changedPaths.push(...filePaths, ...(Array.isArray(deferred.files) ? deferred.files : []));
  clearDeferred(tp); // always consumed once nothing is pending (ask or not)
}
if (changedCode || deferredChanged) ask(sensitive || deferredSensitive, new Set(changedPaths).size);
stop();
