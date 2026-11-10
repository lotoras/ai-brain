#!/usr/bin/env node
'use strict';
/*
 * Fixture tests for session-model-guard.js. Run: node session-model-guard.test.js
 * Each case pipes SessionStart JSON to the hook (with HOME pointed at an empty
 * temp dir so the real settings cascade can't leak in) and checks the injected
 * additionalContext.
 */

const assert = require('node:assert');
const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const HOOK = path.join(__dirname, 'session-model-guard.js');
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'smg-test-'));

// A project dir whose settings name Fable and a saved effort — the hook must take
// the model from it and must ignore the effort.
const FABLE_CWD = path.join(HOME, 'fable-project');
fs.mkdirSync(path.join(FABLE_CWD, '.claude'), { recursive: true });
fs.writeFileSync(
  path.join(FABLE_CWD, '.claude', 'settings.json'),
  JSON.stringify({ model: 'claude-fable-5-2', effortLevel: 'max' })
);

function runRaw(input, env) {
  const r = spawnSync(process.execPath, [HOOK], {
    input, encoding: 'utf8',
    env: Object.assign({}, process.env, { HOME, USERPROFILE: HOME, CLAUDE_CODE_EFFORT_LEVEL: '' }, env || {}),
  });
  assert.strictEqual(r.status, 0, 'hook must always exit 0');
  return r.stdout.trim();
}

function context(fields, env) {
  const out = runRaw(JSON.stringify(Object.assign({ hook_event_name: 'SessionStart', source: 'startup', cwd: HOME, session_id: 'smg-test' }, fields)), env);
  return JSON.parse(out).hookSpecificOutput.additionalContext;
}

const OPT_IN = /SESSION_WORKFLOW_POLICY/;
const LOOP = /Work in one main loop/;
const STALE = /strict orchestrator|Never Edit\/Write|cheapest tier|when in doubt, workflow|Opus for judgment|Fable 5(?!\.)/;
// Any trace of the retired effort question.
const WARN = /effortLevel|keep it\?|Switch to/;

const cases = [
  ['opus: opt-in + single loop', { model: 'claude-opus-5-5' }, null, (c) => OPT_IN.test(c) && LOOP.test(c) && /Opus session/.test(c)],
  ['fable: opt-in + single loop', { model: 'claude-fable-5-2' }, null, (c) => OPT_IN.test(c) && LOOP.test(c) && /Fable session/.test(c)],
  ['sonnet: opt-in + single loop', { model: 'claude-sonnet-5-5' }, null, (c) => OPT_IN.test(c) && LOOP.test(c) && /Sonnet session/.test(c)],
  ['haiku: opt-in only', { model: { id: 'claude-haiku-5-5' } }, null, (c) => OPT_IN.test(c) && !LOOP.test(c)],
  ['unknown: opt-in + single loop + model note', {}, null, (c) => OPT_IN.test(c) && LOOP.test(c) && /could not be read/.test(c)],
  ['model from the settings cascade', { cwd: FABLE_CWD }, null, (c) => /Fable session/.test(c)],
  ['no stale wording (fable)', { model: 'claude-fable-5-2' }, null, (c) => !STALE.test(c)],
  ['no stale wording (opus)', { model: 'claude-opus-5-5' }, null, (c) => !STALE.test(c)],
  ['no stale wording (sonnet)', { model: 'claude-sonnet-5-5' }, null, (c) => !STALE.test(c)],
  ['no stale wording (unknown)', {}, null, (c) => !STALE.test(c)],
  ['spawn rule names the fork', { model: 'claude-opus-5-5' }, null, (c) => /fork/.test(c)],
  ['Haiku Explore locates only', { model: 'claude-opus-5-5' }, null, (c) => /paths and line ranges, not conclusions/.test(c)],
  ['judgment parts run on the session model', { model: 'claude-fable-5-2' }, null, (c) => /runs on the session model/.test(c)],
  ['fable high effort: no question', { model: 'claude-fable-5-2' }, { CLAUDE_CODE_EFFORT_LEVEL: 'high' }, (c) => !WARN.test(c)],
  ['fable xhigh effort: no question', { model: 'claude-fable-5-2' }, { CLAUDE_CODE_EFFORT_LEVEL: 'xhigh' }, (c) => !WARN.test(c)],
  ['fable max effort: no question', { model: 'claude-fable-5-2' }, { CLAUDE_CODE_EFFORT_LEVEL: 'max' }, (c) => !WARN.test(c)],
  ['fable max effort in settings: no question', { cwd: FABLE_CWD }, null, (c) => !WARN.test(c)],
  ['unknown model: no effort note', {}, { CLAUDE_CODE_EFFORT_LEVEL: 'xhigh' }, (c) => !/effort appears/.test(c) && !WARN.test(c)],
];

let failed = 0;
for (const [name, fields, env, check] of cases) {
  let ok = false;
  try { ok = check(context(fields, env)); } catch (_) { ok = false; }
  if (ok) console.log('ok   ' + name);
  else { failed++; console.log('FAIL ' + name); }
}
// fail-open on garbage: still exits 0 and emits valid JSON (opt-in at minimum)
try {
  const out = runRaw('not json');
  if (out === '' || OPT_IN.test(JSON.parse(out).hookSpecificOutput.additionalContext)) console.log('ok   fails open on invalid JSON');
  else { failed++; console.log('FAIL fails open on invalid JSON'); }
} catch (_) { failed++; console.log('FAIL fails open on invalid JSON'); }

try { fs.rmSync(HOME, { recursive: true, force: true }); } catch (_) {}
console.log(failed ? failed + ' failed' : 'all passed');
process.exit(failed ? 1 : 0);
