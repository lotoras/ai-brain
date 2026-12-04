#!/usr/bin/env node
'use strict';
/*
 * Fixture tests for threebrain-after-task.js. Run: node threebrain-after-task.test.js
 * Each case writes a transcript (and optionally a sibling <name>/subagents/agent-X.jsonl)
 * to a temp dir, pipes Stop-hook JSON to the hook, and checks block vs silent.
 * Silent = exit 0 and empty stdout.
 * Every hook run gets HOME/USERPROFILE pointed at a per-test temp dir (os.homedir() reads
 * USERPROFILE on Windows, HOME elsewhere) so the codex plugin lookup never sees the real machine.
 */

const assert = require('node:assert');
const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const HOOK = path.join(__dirname, 'threebrain-after-task.js');
const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'threebrain-test-'));
const T0 = Date.parse('2026-01-01T12:00:00Z');
const ts = function (offsetSec) { return new Date(T0 + offsetSec * 1000).toISOString(); };

// --- fixture record builders ---
function typed(text, t) { return { type: 'user', timestamp: ts(t), message: { role: 'user', content: text } }; }
function tool(name, input, t) {
  return { type: 'assistant', timestamp: ts(t), message: { role: 'assistant', content: [{ type: 'tool_use', id: 'tu_' + t, name: name, input: input }] } };
}
function text(s, t) { return { type: 'assistant', timestamp: ts(t), message: { role: 'assistant', content: [{ type: 'text', text: s }] } }; }
function agentResult(agentId, t) {
  return {
    type: 'user', timestamp: ts(t), toolUseResult: { agentId: agentId, status: 'completed' },
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu', content: 'done' }] }
  };
}
function notification(agentId, t) {
  return { type: 'user', timestamp: ts(t), message: { role: 'user', content: '<task-notification><task-id>' + agentId + '</task-id><status>completed</status></task-notification>' } };
}

let n = 0;
// Write a fixture; returns the transcript path. `subagents` = { agentId: [records] }.
// Every agent with a subagent transcript gets an agent-<id>.meta.json marked finished (as a
// completed subagent has). `metas` = { agentId: metaObject } overrides/adds meta files, e.g. {} for a
// still-running agent (no `finished` key) — with a transcript it is "pending". Bash-style task ids get neither.
function fixture(records, subagents, metas) {
  const dir = path.join(ROOT, 'case' + (++n));
  fs.mkdirSync(dir, { recursive: true });
  const tp = path.join(dir, 'session.jsonl');
  fs.writeFileSync(tp, records.map(function (r) { return JSON.stringify(r); }).join('\n') + '\n');
  const all = {};
  Object.keys(subagents || {}).forEach(function (id) { all[id] = { finished: true }; });
  Object.keys(metas || {}).forEach(function (id) { all[id] = metas[id]; });
  Object.keys(all).forEach(function (id) {
    const sd = path.join(dir, 'session', 'subagents');
    fs.mkdirSync(sd, { recursive: true });
    fs.writeFileSync(path.join(sd, 'agent-' + id + '.meta.json'), JSON.stringify(all[id]));
  });
  Object.keys(subagents || {}).forEach(function (id) {
    const sd = path.join(dir, 'session', 'subagents');
    fs.writeFileSync(path.join(sd, 'agent-' + id + '.jsonl'),
      subagents[id].map(function (r) { return JSON.stringify(r); }).join('\n') + '\n');
  });
  return tp;
}

// Session-dir helpers for the pending/deferral cases.
function sessionDir(tp) { return path.join(path.dirname(tp), 'session'); }
function deferredFile(tp) { return path.join(sessionDir(tp), 'threebrain-deferred.json'); }
function setMeta(tp, id, meta) {
  fs.writeFileSync(path.join(sessionDir(tp), 'subagents', 'agent-' + id + '.meta.json'), JSON.stringify(meta));
}
function rewriteAgent(tp, id, records) {
  fs.writeFileSync(path.join(sessionDir(tp), 'subagents', 'agent-' + id + '.jsonl'),
    records.map(function (r) { return JSON.stringify(r); }).join(String.fromCharCode(10)) + String.fromCharCode(10));
}
function rewrite(tp, records) {
  fs.writeFileSync(tp, records.map(function (r) { return JSON.stringify(r); }).join('\n') + '\n');
}

function asyncLaunch(agentId, t) {
  return {
    type: 'user', timestamp: ts(t), toolUseResult: { isAsync: true, agentId: agentId, status: 'async_launched' },
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu', content: 'launched' }] }
  };
}

// A fresh empty fake home per call; `plugins` = version dir names that get a companion script.
function fakeHome(plugins) {
  const home = fs.mkdtempSync(path.join(ROOT, 'home-'));
  (plugins || []).forEach(function (v) {
    const sd = path.join(home, '.claude', 'plugins', 'cache', 'openai-codex', 'codex', v, 'scripts');
    fs.mkdirSync(sd, { recursive: true });
    fs.writeFileSync(path.join(sd, 'codex-companion.mjs'), '// fake\n');
  });
  return home;
}

function run(tp, extra, home) {
  const h = home || fakeHome();
  const r = spawnSync(process.execPath, [HOOK], {
    input: JSON.stringify(Object.assign({ transcript_path: tp }, extra || {})), encoding: 'utf8',
    env: Object.assign({}, process.env, { HOME: h, USERPROFILE: h })
  });
  assert.strictEqual(r.status, 0, 'hook must exit 0: ' + r.stderr);
  return r.stdout;
}
function expectBlock(out) {
  assert.ok(out.length > 0, 'expected a block, got silence');
  const j = JSON.parse(out);
  assert.strictEqual(j.decision, 'block');
  return j.reason;
}
function expectSilent(out) { assert.strictEqual(out, '', 'expected silence, got: ' + out.slice(0, 120)); }

const cases = [];
function test(name, fn) { cases.push([name, fn]); }

test('(a) Edit on src/foo.js -> block, plain review', function () {
  const reason = expectBlock(run(fixture([typed('fix it', 0), tool('Edit', { file_path: 'C:\\app\\src\\foo.js' }, 1)])));
  assert.ok(reason.includes('Review + Simplify'));
  assert.ok(reason.includes('review --scope working-tree'));
  assert.ok(!reason.includes('adversarial'));
  // Small change: the proposal is Codex alone, Claude medium, Codex high.
  assert.ok(reason.includes('options "Codex" / "Both" / "Claude".'), reason);
  assert.ok(reason.includes('options "medium" / "high" / "xhigh" / "max".'), reason);
  assert.ok(reason.includes('options "high" / "low" / "medium" / "xhigh".'), reason);
  assert.ok(reason.includes('task --fresh --effort <level>'));
  // One dialog; the follow-ups carry the show condition the prompt-board card reads.
  assert.ok(reason.includes('one AskUserQuestion call'));
  assert.ok(reason.includes('[when: threebrain = Review + Simplify | Review]'));
  assert.ok(reason.includes('[when: Reviewer = Both | Claude]'));
  assert.ok(reason.includes('[when: Reviewer = Both | Codex]'));
  assert.ok(!reason.includes('sensitive-path rule'));
});

test('(a2) more than 5 distinct files -> proposal is both reviewers; repeats of one file do not count', function () {
  const many = [typed('go', 0)];
  for (let i = 0; i < 6; i++) many.push(tool('Edit', { file_path: '/app/src/f' + i + '.js' }, i + 1));
  let reason = expectBlock(run(fixture(many)));
  assert.ok(reason.includes('options "Both" / "Codex" / "Claude".'), reason);
  assert.ok(reason.includes('options "high" / "medium" / "xhigh" / "max".'), reason);
  assert.ok(reason.includes('6 files changed'));
  assert.ok(!reason.includes('adversarial'));
  const same = [typed('go', 0)];
  for (let i = 0; i < 6; i++) same.push(tool('Edit', { file_path: '/app/src/one.js' }, i + 1));
  reason = expectBlock(run(fixture(same)));
  assert.ok(reason.includes('options "Codex" / "Both" / "Claude".'), reason);
});

test('(b) Edit on src/auth/Hasher.php -> adversarial review', function () {
  const reason = expectBlock(run(fixture([typed('fix it', 0), tool('Edit', { file_path: '/app/src/auth/Hasher.php' }, 1)])));
  assert.ok(reason.includes('adversarial-review --scope working-tree'));
  assert.ok(reason.includes('Review + Simplify'));
  // Sensitive path: both reviewers, and Codex at the native level so the proposal runs the
  // real adversarial-review command; the reason names the sensitive-path rule.
  assert.ok(reason.includes('options "Both" / "Codex" / "Claude".'), reason);
  assert.ok(reason.includes('options "high" / "low" / "medium" / "xhigh".'), reason);
  assert.ok(reason.includes('sensitive-path rule calls for the Codex adversarial review'));
  assert.ok(reason.includes('Be adversarial'));
});

test('(b2) migrations / billing / path-start / Windows separators are sensitive; "authors" is not', function () {
  [['/app/db/migrations/001.sql'], ['billing\\Invoice.php'], ['src/auth/x.php'], ['C:\\app\\src\\auth\\x.php']].forEach(function (p) {
    const reason = expectBlock(run(fixture([typed('go', 0), tool('Write', { file_path: p[0] }, 1)])));
    assert.ok(reason.includes('adversarial-review --scope working-tree'), p[0]);
  });
  const reason = expectBlock(run(fixture([typed('go', 0), tool('Write', { file_path: '/app/src/authors/x.js' }, 1)])));
  assert.ok(!reason.includes('adversarial'));
});

test('(c) subagent Write after the boundary -> block', function () {
  const tp = fixture(
    [typed('delegate', 0), tool('Agent', { subagent_type: 'general-purpose', prompt: 'x' }, 1), agentResult('abc123', 10)],
    { abc123: [tool('Write', { file_path: '/app/src/foo.js' }, 5)] });
  expectBlock(run(tp));
});

test('(c2) subagent writing under billing/ -> adversarial', function () {
  const tp = fixture(
    [typed('delegate', 0), tool('Agent', { subagent_type: 'general-purpose', prompt: 'x' }, 1), agentResult('abc123', 10)],
    { abc123: [tool('Write', { file_path: '/app/billing/Pay.php' }, 5)] });
  assert.ok(expectBlock(run(tp)).includes('adversarial-review --scope working-tree'));
});

test('(d) subagent Write before the boundary -> silent', function () {
  const tp = fixture(
    [typed('earlier work', -100), typed('delegate', 0), tool('Agent', { subagent_type: 'general-purpose', prompt: 'x' }, 1), agentResult('abc123', 10)],
    { abc123: [tool('Write', { file_path: '/app/src/foo.js' }, -50)] });
  expectSilent(run(tp));
});

test('(d2) resumed agent: old edit ignored, new edit counted', function () {
  const tp = fixture(
    [typed('again', 0), tool('SendMessage', { to: 'abc123', message: 'more' }, 1)],
    { abc123: [tool('Write', { file_path: '/a.js' }, -50)] });
  expectSilent(run(tp));
  const tp2 = fixture(
    [typed('again', 0), tool('SendMessage', { to: 'abc123', message: 'more' }, 1)],
    { abc123: [tool('Write', { file_path: '/a.js' }, -50), tool('Edit', { file_path: '/a.js' }, 5)] });
  expectBlock(run(tp2));
});

test('(e) codex:codex-rescue Agent call -> block', function () {
  expectBlock(run(fixture([typed('rescue', 0), tool('Agent', { subagent_type: 'codex:codex-rescue', prompt: 'fix' }, 1)])));
});

test('(f) read-only transcript -> silent', function () {
  expectSilent(run(fixture([typed('what is this', 0), tool('Read', { file_path: '/a.js' }, 1), text('it is a file', 2)])));
});

test('(g) stop_hook_active -> silent', function () {
  expectSilent(run(fixture([typed('fix', 0), tool('Edit', { file_path: '/a.js' }, 1)]), { stop_hook_active: true }));
});

test('(h) prior hook reason present -> silent', function () {
  const reasonText = 'THREEBRAIN_AFTER_TASK: This task changed code. Before you finish...';
  expectSilent(run(fixture([typed('fix', 0), tool('Edit', { file_path: '/a.js' }, 1), typed(reasonText, 2)])));
});

test('(i) task-notification is not a turn boundary; async agent edit counted', function () {
  const tp = fixture(
    [typed('start async', 0), tool('Agent', { subagent_type: 'general-purpose', run_in_background: true, prompt: 'x' }, 1), notification('async9', 20)],
    { async9: [tool('Edit', { file_path: '/a.js' }, 10)] });
  expectBlock(run(tp));
});

test('(j) missing subagent file / missing transcript -> silent', function () {
  expectSilent(run(fixture([typed('delegate', 0), agentResult('ghost', 5)])));
  expectSilent(run(path.join(ROOT, 'nope.jsonl')));
});

const AGENT = { subagent_type: 'general-purpose', run_in_background: true, prompt: 'x' };

test('(k) literal null / scalar transcript lines are skipped (edit still blocks); garbage stdin -> exit 0, silent', function () {
  expectBlock(run(fixture([typed('fix it', 0), null, tool('Edit', { file_path: '/app/src/foo.js' }, 1), 42, null])));
  ['not json', 'null', '{"transcript_path":{}}'].forEach(function (raw) {
    const h = fakeHome();
    const r = spawnSync(process.execPath, [HOOK], {
      input: raw, encoding: 'utf8', env: Object.assign({}, process.env, { HOME: h, USERPROFILE: h })
    });
    assert.strictEqual(r.status, 0, raw + ': ' + r.stderr);
    expectSilent(r.stdout);
  });
});

test('(n) newest plugin version wins by numeric compare (1.0.10 > 1.0.6)', function () {
  const home = fakeHome(['1.0.6', '1.0.10', 'latest']);
  const reason = expectBlock(run(fixture([typed('fix', 0), tool('Edit', { file_path: '/a.js' }, 1)]), null, home));
  assert.ok(reason.includes('/1.0.10/scripts/codex-companion.mjs'), reason);
  assert.ok(!reason.includes('/1.0.6/'));
  assert.ok(reason.includes('review --scope working-tree'));
});

test('(n2) the native review command is tied to the effort in ~/.codex/config.toml', function () {
  const recs = [typed('fix', 0), tool('Edit', { file_path: '/app/src/auth/x.php' }, 1)];
  const withCfg = function (body) {
    const home = fakeHome(['1.0.6']);
    fs.mkdirSync(path.join(home, '.codex'), { recursive: true });
    fs.writeFileSync(path.join(home, '.codex', 'config.toml'), body);
    return expectBlock(run(fixture(recs), null, home));
  };
  // No config -> high.
  assert.ok(expectBlock(run(fixture(recs), null, fakeHome(['1.0.6']))).includes('at effort "high" (the level in ~/.codex/config.toml) run node'));
  // Config at xhigh -> native command at xhigh, and the sensitive proposal follows it.
  let reason = withCfg('model = "x"\nmodel_reasoning_effort = "xhigh"\n');
  assert.ok(reason.includes('at effort "xhigh" (the level in ~/.codex/config.toml) run node'), reason);
  assert.ok(reason.includes('options "xhigh" / "low" / "medium" / "high".'), reason);
  // A level that is not on offer -> the task command only.
  reason = withCfg('model_reasoning_effort = "minimal"\n');
  assert.ok(!reason.includes('adversarial-review --scope working-tree'), reason);
  assert.ok(reason.includes('Codex reviewer — run node'), reason);
  assert.ok(reason.includes('Be adversarial'));
});

test('(o) no plugin dir -> fallback wording, still the review args', function () {
  const reason = expectBlock(run(fixture([typed('fix', 0), tool('Edit', { file_path: '/a.js' }, 1)])));
  assert.ok(reason.includes('scripts/codex-companion.mjs'));
  assert.ok(reason.includes("codex@openai-codex plugin's"));
  assert.ok(reason.includes('review --scope working-tree'));
  assert.ok(!reason.includes('node "'));
});

const EDIT = function (t) { return tool('Edit', { file_path: '/a.js' }, t); };
const READ = function (t) { return tool('Read', { file_path: '/a.js' }, t); };

test('(A) Edit + unfinished agent -> silent and deferral file written', function () {
  const tp = fixture([typed('go', 0), tool('Agent', AGENT, 1), asyncLaunch('bg1', 2), EDIT(3)],
    { bg1: [READ(5)] }, { bg1: {} });
  expectSilent(run(tp));
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(deferredFile(tp), 'utf8')), { changed: true, sensitive: false, agents: { bg1: T0 }, files: ['/a.js'] });
});

test('(A2) main-loop edits made while an agent was pending still count in the replayed proposal', function () {
  const recs = [typed('go', 0), tool('Agent', AGENT, 1), asyncLaunch('bg1', 2)];
  for (let i = 0; i < 6; i++) recs.push(tool('Edit', { file_path: '/app/src/f' + i + '.js' }, 3 + i));
  const tp = fixture(recs, { bg1: [READ(5)] }, { bg1: {} });
  expectSilent(run(tp));
  setMeta(tp, 'bg1', { finished: true });
  rewrite(tp, [typed('go', 0), typed('and now?', 20), READ(21), notification('bg1', 30)]);
  const reason = expectBlock(run(tp));
  assert.ok(reason.includes('6 files changed'), reason);
  assert.ok(reason.includes('options "Both" / "Codex" / "Claude".'), reason);
});

test('(B) later Stop, agent finished, read-only window -> block, deferral file deleted', function () {
  const tp = fixture([typed('go', 0), tool('Agent', AGENT, 1), asyncLaunch('bg1', 2), EDIT(3)],
    { bg1: [READ(5)] }, { bg1: {} });
  expectSilent(run(tp));
  setMeta(tp, 'bg1', { finished: true });
  rewrite(tp, [typed('go', 0), typed('and now?', 10), READ(11), notification('bg1', 20)]);
  expectBlock(run(tp));
  assert.ok(!fs.existsSync(deferredFile(tp)), 'deferral file must be deleted');
});

test('(C) unfinished meta but transcript 2h stale -> not pending -> Edit blocks', function () {
  const tp = fixture([typed('go', 0), EDIT(1)], { bg1: [READ(5)] }, { bg1: {} });
  const old = new Date(Date.now() - 2 * 60 * 60 * 1000);
  fs.utimesSync(path.join(sessionDir(tp), 'subagents', 'agent-bg1.jsonl'), old, old);
  expectBlock(run(tp));
});

test('(D) deferral file + hook reason in window -> silent, file deleted', function () {
  const reasonText = 'THREEBRAIN_AFTER_TASK: This task changed code. Before you finish...';
  const tp = fixture([typed('go', 0), EDIT(1), typed(reasonText, 2)]);
  fs.mkdirSync(sessionDir(tp), { recursive: true });
  fs.writeFileSync(deferredFile(tp), '{"sensitive":false}');
  expectSilent(run(tp));
  assert.ok(!fs.existsSync(deferredFile(tp)), 'deferral file must be deleted');
});

test('(E) resumed agent (meta without finished) + Edit -> silent', function () {
  const tp = fixture([typed('go', 0), tool('Agent', AGENT, 1), asyncLaunch('bg1', 2), notification('bg1', 10),
    tool('SendMessage', { to: 'bg1', message: 'more' }, 11), EDIT(12)], { bg1: [READ(5)] }, { bg1: {} });
  expectSilent(run(tp));
});

test('(F) Bash-style notification (no meta) + read-only window -> silent, no file', function () {
  const tp = fixture([typed('go', 0), READ(1), notification('b3674gaqb', 20)]);
  expectSilent(run(tp));
  assert.ok(!fs.existsSync(deferredFile(tp)));
});

test('(G) sensitive edit deferred, later read-only window after finish -> adversarial block', function () {
  const tp = fixture([typed('go', 0), tool('Write', { file_path: '/app/src/auth/Hasher.php' }, 1), asyncLaunch('bg1', 2)],
    { bg1: [READ(5)] }, { bg1: {} });
  expectSilent(run(tp));
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(deferredFile(tp), 'utf8')), { changed: true, sensitive: true, agents: { bg1: T0 }, files: ['/app/src/auth/Hasher.php'] });
  setMeta(tp, 'bg1', { finished: true });
  rewrite(tp, [typed('go', 0), typed('status?', 10), READ(11)]);
  assert.ok(expectBlock(run(tp)).includes('adversarial-review --scope working-tree'));
});

// (H)/(I): agent pending at Stop 1 with a read-only window (so nothing is "changed" yet); Stop 2 is a
// newer typed turn whose own window starts after the agent's work, so only the recorded `since` finds it.
function stopOnePending() {
  const tp = fixture([typed('go', 0), READ(1), tool('Agent', AGENT, 2), asyncLaunch('bg1', 3)],
    { bg1: [READ(5)] }, { bg1: {} });
  expectSilent(run(tp));
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(deferredFile(tp), 'utf8')),
    { changed: false, sensitive: false, agents: { bg1: T0 }, files: [] });
  setMeta(tp, 'bg1', { finished: true });
  rewrite(tp, [typed('go', 0), READ(1), typed('later question', 10), READ(11), notification('bg1', 20)]);
  return tp;
}

test('(H) read-only Stop while agent pending, agent edits, newer typed turn, agent done -> block', function () {
  const tp = stopOnePending();
  rewriteAgent(tp, 'bg1', [READ(5), tool('Write', { file_path: '/app/src/foo.js' }, 6)]);
  expectBlock(run(tp));
  assert.ok(!fs.existsSync(deferredFile(tp)));
});

test('(I) same as (H) but the agent never wrote -> silent, file deleted', function () {
  const tp = stopOnePending();
  expectSilent(run(tp));
  assert.ok(!fs.existsSync(deferredFile(tp)));
});

const SCRATCH = 'C:/Users/u/AppData/Local/Temp/claude/C--proj/0a1b2c3d-0000-4000-8000-123456789abc/scratchpad/explain/page.html';
const SCRATCH_BS = SCRATCH.replace(/\//g, '\\');

test('(p) main-loop Write to a scratchpad path only (forward + backslash) -> silent', function () {
  [SCRATCH, SCRATCH_BS].forEach(function (p) {
    expectSilent(run(fixture([typed('explain', 0), tool('Write', { file_path: p }, 1), text('done', 2)])));
  });
  expectSilent(run(fixture([typed('nb', 0), tool('NotebookEdit', { notebook_path: SCRATCH_BS }, 1)])));
});

test('(q) subagent Write to a scratchpad path only (after the boundary) -> silent', function () {
  [SCRATCH, SCRATCH_BS].forEach(function (p) {
    const tp = fixture(
      [typed('delegate', 0), tool('Agent', { subagent_type: 'general-purpose', prompt: 'x' }, 1), agentResult('abc123', 10)],
      { abc123: [tool('Write', { file_path: p }, 5)] });
    expectSilent(run(tp));
  });
});

test('(r) scratchpad Write + Edit on src/foo.js -> block, plain review', function () {
  const reason = expectBlock(run(fixture([typed('go', 0), tool('Write', { file_path: SCRATCH }, 1),
    tool('Edit', { file_path: 'C:\\app\\src\\foo.js' }, 2)])));
  assert.ok(reason.includes('review --scope working-tree'));
  assert.ok(!reason.includes('adversarial'));
});

// isMeta user records (skill bodies, Stop-hook feedback) are not typed turns.
function metaText(s, t) { return { type: 'user', isMeta: true, timestamp: ts(t), message: { role: 'user', content: [{ type: 'text', text: s }] } }; }
const REASON = 'THREEBRAIN_AFTER_TASK: This task changed code. Before you finish...';

test('(s) skill body (isMeta) after the hook reason does not reset the window -> silent', function () {
  expectSilent(run(fixture([typed('fix', 0), EDIT(1), metaText('Stop hook feedback:\n' + REASON, 2),
    metaText('Review target: run /simplify on the changes', 3), EDIT(4)])));
});

test('(t) edit before an isMeta skill body still counts -> block', function () {
  expectBlock(run(fixture([typed('fix', 0), EDIT(1), metaText('Review target: run /simplify', 2)])));
});

// --- review pass: the reviewers the hook asked for, and the fixes that follow them ---
const BRIEF = 'Review the uncommitted working-tree changes for correctness bugs. Read-only: change no files. Report the findings.';
function launchReviewer(agentId, t) {
  return [
    { type: 'assistant', timestamp: ts(t), message: { role: 'assistant', content: [{ type: 'tool_use', id: 'tu_rv_' + agentId, name: 'Agent', input: { subagent_type: 'general-purpose', prompt: BRIEF } }] } },
    { type: 'user', timestamp: ts(t + 1), toolUseResult: { agentId: agentId, status: 'async_launched' },
      message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu_rv_' + agentId, content: 'Async agent launched successfully. agentId: ' + agentId }] } }
  ];
}
// A finished pass up to the launch: task, edit, the hook's ask, one reviewer started.
function askedAndLaunched(agentId) {
  return [typed('fix it', 0), EDIT(1), metaText('Stop hook feedback:\n' + REASON, 2)].concat(launchReviewer(agentId, 3));
}

test('(u1) a Write to a loose file in the OS temp folder is not a code change -> silent', function () {
  ['C:\\Users\\x\\AppData\\Local\\Temp\\probe.js', '/tmp/probe.py', 'C:\\Users\\x\\AppData\\Local\\Temp\\claude\\a\\b\\patch.py'].forEach(function (p) {
    expectSilent(run(fixture([typed('check', 0), tool('Write', { file_path: p }, 1)])));
  });
  // A repository that lives in a temp subfolder still counts.
  expectBlock(run(fixture([typed('fix', 0), tool('Edit', { file_path: 'C:\\Users\\x\\AppData\\Local\\Temp\\proj\\src\\a.js' }, 1)])));
});

test('(u2) a reviewer the hook asked for wrote a file itself -> never counts', function () {
  const recs = askedAndLaunched('rv1').concat([typed('one question', 10), READ(11), notification('rv1', 20)]);
  expectSilent(run(fixture(recs, { rv1: [tool('Write', { file_path: '/app/src/helper.js' }, 15)] })));
});

test('(u3) main-loop edits after the reviewer finished are the fixes of that pass -> silent', function () {
  const recs = askedAndLaunched('rv1').concat([typed('one question', 10), READ(11), notification('rv1', 20), EDIT(21), EDIT(22)]);
  expectSilent(run(fixture(recs, { rv1: [READ(15)] })));
});

test('(u4) an edit before the reviewer finished is new work -> block', function () {
  const recs = askedAndLaunched('rv1').concat([typed('new task', 10), EDIT(11), notification('rv1', 20), EDIT(21)]);
  expectBlock(run(fixture(recs, { rv1: [READ(15)] })));
});

test('(u5) Codex reviewer started by Bash in the background: fixes after its notification -> silent', function () {
  const recs = [typed('fix it', 0), EDIT(1), metaText('Stop hook feedback:\n' + REASON, 2),
    tool('Bash', { command: 'node "C:/x/scripts/codex-companion.mjs" review --scope working-tree', run_in_background: true }, 3),
    { type: 'user', timestamp: ts(4), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu_3', content: 'Command running in background with ID: bx1. Output is being written to: ...' }] } },
    typed('one question', 10), notification('bx1', 20), EDIT(21)];
  expectSilent(run(fixture(recs)));
});

test('(u6) a notification from another agent does not make later edits review fixes -> block', function () {
  const recs = askedAndLaunched('rv1').concat([typed('new task', 10), notification('other1', 20), EDIT(21)]);
  expectBlock(run(fixture(recs, { rv1: [READ(15)], other1: [READ(15)] })));
});

test('(u7) fixes while a second reviewer still runs are not deferred as a code change', function () {
  const first = askedAndLaunched('rv1').concat(launchReviewer('rv2', 5));
  const tp = fixture(first.concat([typed('one question', 10), notification('rv1', 20), EDIT(21)]),
    { rv1: [READ(15)], rv2: [READ(15)] }, { rv2: {} });
  expectSilent(run(tp));
  assert.strictEqual(JSON.parse(fs.readFileSync(deferredFile(tp), 'utf8')).changed, false);
  setMeta(tp, 'rv2', { finished: true });
  rewrite(tp, first.concat([typed('one question', 10), notification('rv1', 20), EDIT(21), notification('rv2', 30), EDIT(31)]));
  expectSilent(run(tp));
});

// --- edits made through the shell (Bash / PowerShell) ---
// A shell call plus its result. "diff" = Claude Code's own record of the files the command changed.
function shell(command, t, diff, opt) {
  const o = opt || {};
  const use = tool(o.tool || 'Bash', { command: command }, t);
  if (o.cwd) use.cwd = o.cwd;
  return [use, {
    type: 'user', timestamp: ts(t + 1), toolUseResult: diff ? { stdout: '', bashEditDiff: diff } : { stdout: '' },
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu_' + t, content: '' }] }
  }];
}
function diffOf(paths, extra) {
  return Object.assign({ files: paths.map(function (p) { return { filePath: p, hunks: [] }; }), moreFiles: 0 }, extra || {});
}
function shellCase(command, diff, opt) { return fixture([typed('go', 0)].concat(shell(command, 1, diff, opt))); }
// A real repository with src/a.js (modified now, so after every fixture timestamp) and an ignored out/.
function repo() {
  const d = fs.mkdtempSync(path.join(ROOT, 'repo-'));
  spawnSync('git', ['init', '-q'], { cwd: d });
  fs.mkdirSync(path.join(d, 'src')); fs.mkdirSync(path.join(d, 'out'));
  fs.writeFileSync(path.join(d, '.gitignore'), 'out/\n');
  fs.writeFileSync(path.join(d, 'src', 'a.js'), 'x\n');
  fs.writeFileSync(path.join(d, 'out', 'log.txt'), 'x\n');
  return d;
}

test('(v1) Bash command that changed a project file -> block; capped list: changedFiles counts too', function () {
  expectBlock(run(shellCase("python - <<'E'\nE", diffOf(['C:\\app\\src\\foo.js']))));
  const many = ['1', '2', '3', '4', '5', '6'].map(function (x) { return 'C:\\app\\src\\' + x + '.js'; });
  const reason = expectBlock(run(shellCase('python fix.py', diffOf(many.slice(0, 5), { moreFiles: 1, changedFiles: many }))));
  assert.ok(reason.includes('6 files changed'), reason);
});

test('(v2) Bash change on a sensitive path -> adversarial', function () {
  assert.ok(expectBlock(run(shellCase('sed -i s/a/b/ x.php', diffOf(['C:\\app\\database\\migrations\\x.php'])))).includes('adversarial-review --scope working-tree'));
});

test('(v3) read-only command, commit, throwaway file -> silent', function () {
  expectSilent(run(shellCase('git status', diffOf([]))));
  expectSilent(run(shellCase('git add -A && git commit -q -m "fix" && git push', null)));
  expectSilent(run(shellCase('cat > /tmp/q.sql <<E\nE', diffOf(['C:\\Users\\x\\AppData\\Local\\Temp\\q.sql']))));
});

test('(v4) git moved the files (pull, merge, checkout) -> silent; an edit in the same command -> block', function () {
  const d = diffOf(['C:\\app\\src\\foo.js']);
  ['git pull --ff-only -q', 'git merge -q origin/main 2>&1 | tail -3', 'git checkout -- src/foo.js'].forEach(function (c) { expectSilent(run(shellCase(c, d))); });
  expectBlock(run(shellCase('git checkout -q main && sed -i s/a/b/ src/foo.js', d)));
});

test('(v5) shared diff (a parallel chat edits too): only a file the command names counts', function () {
  const d = diffOf(['C:\\app\\src\\foo.js'], { shared: true });
  expectSilent(run(shellCase('vendor/bin/pest > /tmp/log.txt', d)));
  expectBlock(run(shellCase('sed -i s/a/b/ src/foo.js', d)));
});

test('(v6) subagent edit through Bash -> block; before the boundary -> silent', function () {
  const d = diffOf(['/app/src/foo.js']);
  const recs = [typed('delegate', 0), tool('Agent', { subagent_type: 'general-purpose', prompt: 'x' }, 1), agentResult('abc123', 10)];
  expectBlock(run(fixture(recs, { abc123: shell('python fix.py', 5, d) })));
  expectSilent(run(fixture([typed('old', -100)].concat(recs), { abc123: shell('python fix.py', -50, d) })));
});

test('(v7) no diff recorded (other checkout, PowerShell, background): a named file written since -> block', function () {
  const d = repo(), fwd = d.replace(/\\/g, '/');
  expectBlock(run(shellCase('cd "' + fwd + '" && sed -i s/a/b/ src/a.js', null, { cwd: ROOT })));
  expectBlock(run(shellCase("cd '" + fwd + "/src'; python - <<'E'\np='a.js'\nopen(p,'w').write(s)\nE", null, { cwd: ROOT })));
  expectBlock(run(shellCase('Set-Content -Path src\\a.js -Value x', null, { cwd: d, tool: 'PowerShell' })));
  if (process.platform === 'win32') {
    const msys = fwd.replace(/^([A-Za-z]):/, function (_, c) { return '/' + c.toLowerCase(); });
    expectBlock(run(shellCase('cd ' + msys + ' && sed -i s/a/b/ src/a.js', null, { cwd: ROOT })));
  }
});

test('(v8) no diff recorded: read-only, older, ignored and non-repository files -> silent', function () {
  const d = repo();
  expectSilent(run(shellCase('cat src/a.js', null, { cwd: d })));
  expectSilent(run(shellCase('npm test > out/log.txt', null, { cwd: d })));
  const loose = fs.mkdtempSync(path.join(ROOT, 'loose-'));
  fs.writeFileSync(path.join(loose, 'b.js'), 'x');
  expectSilent(run(shellCase('echo x > b.js', null, { cwd: loose })));
  const old = new Date(T0 - 3600 * 1000);
  fs.utimesSync(path.join(d, 'src', 'a.js'), old, old);
  expectSilent(run(shellCase('cp src/a.js /tmp/a.js', null, { cwd: d })));
});

test('(v9) Bash fixes after the reviewer finished -> silent; a Bash edit before that -> block', function () {
  const d = diffOf(['/app/src/foo.js']);
  const start = askedAndLaunched('rv1').concat([typed('next', 10)]);
  expectSilent(run(fixture(start.concat([notification('rv1', 20)], shell('python fix.py', 21, d)), { rv1: [READ(15)] })));
  expectBlock(run(fixture(start.concat(shell('python fix.py', 11, d), [notification('rv1', 20)]), { rv1: [READ(15)] })));
});

test('(v10) a command that cannot write is not the author of a recorded change (parallel chat, not marked shared) -> silent', function () {
  const d = diffOf(['/app/src/foo.js']);
  ['gh pr view 648 --json title', 'grep -n x app/a.php | head; git log -3', 'ls; plink.exe -batch host true 2>/tmp/e'].forEach(function (c) { expectSilent(run(shellCase(c, d))); });
  ['python -I /tmp/fix.py', '"C:/php/php.exe" artisan make:model X', './node_modules/.bin/eslint --fix .', 'bash tools/gen.sh'].forEach(function (c) { expectBlock(run(shellCase(c, d))); });
});

let failed = 0;
cases.forEach(function (c) {
  try { c[1](); console.log('ok   ' + c[0]); } catch (e) { failed++; console.log('FAIL ' + c[0] + '\n     ' + e.message); }
});
try { fs.rmSync(ROOT, { recursive: true, force: true }); } catch (_) { /* best effort */ }
console.log(failed ? failed + ' failed' : 'all ' + cases.length + ' passed');
process.exit(failed ? 1 : 0);
