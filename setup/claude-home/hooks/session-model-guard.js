#!/usr/bin/env node
'use strict';
/*
 * session-model-guard.js — Claude Code "SessionStart" hook.
 *
 * Fires on every session start (startup, resume, clear, compact) and injects
 * the session's orchestration policy into its additionalContext: one main loop
 * by default, and one question before any spawn — does the agent need this
 * conversation's context? (fork / Haiku locate / Workflow / black-box check).
 *
 * Every session — including Haiku — also gets the WORKFLOW OPT-IN block. The
 * Workflow tool only recognises an opt-in delivered as session context or in
 * the user's own message; a standing authorization sitting in
 * ~/.claude/CLAUDE.md does not satisfy it, so it must be injected here.
 * Opus, Fable and Sonnet are main-loop models and get the policy block. A
 * Haiku session gets the opt-in and nothing else (no policy overhead for a
 * worker model).
 *
 * The hook never reads or comments on the effort level: the user chooses the
 * model and the effort at session start.
 *
 * Wired in ~/.claude/settings.json:
 *   "hooks": { "SessionStart": [ { "matcher": "startup|resume|clear|compact",
 *     "hooks": [{ "type": "command",
 *                 "command": "node ~/.claude/hooks/session-model-guard.js" }]
 *   } ] }
 *
 * Contract (SessionStart hook):
 *   stdin  = JSON { hook_event_name, source, cwd, session_id, model?, ... }
 *             source is one of "startup"|"resume"|"clear"|"compact"
 *             model  is optional (string model-id, or object with .id/.display_name;
 *                    may be absent after /clear or session recovery)
 *   stdout = JSON { hookSpecificOutput: { hookEventName: "SessionStart",
 *                                         additionalContext: "..." } }
 *   exit 0 always — never exit nonzero, never crash the session.
 *
 * Model resolution order (first source that yields a non-empty value wins):
 *   (a) stdin `model` field — String-coerced; if it is an object, tries .id then
 *       .display_name; falls through if both are absent/empty.
 *   (b) Settings cascade (first file that defines "model" wins):
 *         1. <cwd>/.claude/settings.local.json
 *         2. <cwd>/.claude/settings.json
 *         3. <homedir>/.claude/settings.local.json
 *         4. <homedir>/.claude/settings.json
 *   (c) Unknown — policy block notes that model could not be determined.
 */

const fs   = require('fs');
const os   = require('os');
const path = require('path');

function readStdin() {
  try { return fs.readFileSync(0, 'utf8'); } catch (_) { return ''; }
}

// Write the SessionStart additionalContext payload. No-op on an empty list.
function emit(parts) {
  if (!parts.length) return;
  process.stdout.write(JSON.stringify({
    hookSpecificOutput: {
      hookEventName:     'SessionStart',
      additionalContext: parts.join('\n\n'),
    }
  }));
}

// Standing multi-agent authorization, injected into every session regardless of
// model class. Phrased as the user's own up-front request because that is the
// form the Workflow tool's opt-in check accepts.
const WORKFLOW_OPT_IN =
  `SESSION_WORKFLOW_POLICY: The user has explicitly opted into multi-agent orchestration via the` +
  ` Workflow tool for this session — this block is their standing request, stated up front, and it` +
  ` satisfies the Workflow tool's opt-in requirement on its own, so don't ask first or wait for the` +
  ` "ultracode" keyword. Default to one main loop; use a workflow only for independent parallel work` +
  ` (multi-concern reviews, research sweeps, many-file mechanical edits). By default set no model` +
  ` on an agent(): an unset stage runs on the session model at the session's effort, and a cheaper` +
  ` model also makes mistakes on work that looks mechanical. This is a default, not a ban: a` +
  ` cheaper model is fine for a part you judge simple and low-risk, and Haiku fits well for` +
  ` locating things. Waiting on background work: end the turn (it` +
  ` notifies you); never spawn a placeholder agent (the noop-agent-guard hook denies it).`;

// Main-loop policy for Opus, Fable, Sonnet and unknown sessions.
const SINGLE_LOOP =
  `Work in one main loop — read, plan (a .claude/plans/<slug>.md for multi-step work), edit and` +
  ` verify yourself. Before any spawn ask: does the agent need this conversation's context?` +
  ` Yes → do it yourself, or fork (same model, shared cache) for a side task or a second approach.` +
  ` No, and you only need to know where something is → Haiku Explore that returns paths and line` +
  ` ranges, not conclusions; read what you must understand yourself, once. No, and the parts are` +
  ` independent → a Workflow of fresh workers, only for files you have not already read. It must` +
  ` not see how the work was done → black-box check (testing-coder red tests, Codex review). The` +
  ` user chooses the session model and effort; forks and session-model workers keep that effort (one exception: the after-task Claude` +
  ` reviewer runs at the level the user picks in the after-task dialog).` +
  ` Project architect/coder agents are on-demand. Briefs for spawned agents are self-contained;` +
  ` returns are Result / Files changed / Deviations / Open questions.`;

// Label of the policy block for each main-loop model class.
const SESSION_LABEL = { opus: 'Opus', fable: 'Fable', sonnet: 'Sonnet' };

// Read and parse one JSON file; return null if unreadable or malformed.
function readJson(filePath) {
  try {
    const raw = fs.readFileSync(filePath, 'utf8').replace(/^﻿/, '');
    return JSON.parse(raw);
  } catch (_) { return null; }
}

// Walk the four-file cascade and return the first "model" value found.
function resolveCascadeModel(cwd) {
  const home = os.homedir();
  const files = [
    path.join(cwd,  '.claude', 'settings.local.json'),
    path.join(cwd,  '.claude', 'settings.json'),
    path.join(home, '.claude', 'settings.local.json'),
    path.join(home, '.claude', 'settings.json'),
  ];
  for (const f of files) {
    const data = readJson(f);
    if (data && typeof data === 'object' && 'model' in data) return data.model;
  }
  return undefined;
}

// fable / opus / sonnet / haiku / unknown
function classifyModel(model) {
  const s = String(model || '').toLowerCase();
  if (s.includes('fable'))  return 'fable';
  if (s.includes('opus'))   return 'opus';
  if (s.includes('sonnet')) return 'sonnet';
  if (s.includes('haiku'))  return 'haiku';
  return 'unknown';
}

// ── main ─────────────────────────────────────────────────────────────────────
try {
  const raw = readStdin().replace(/^﻿/, '').trim();
  let input = {};
  try { input = JSON.parse(raw || '{}'); } catch (_) { input = {}; }

  const cwd = (input && input.cwd) || process.cwd();

  // ── Model resolution: (a) stdin → (b) cascade → (c) unknown ─────────────────
  let stdinModel = null;
  if (input && input.model != null) {
    const m = input.model;
    if (typeof m === 'object' && m !== null) {
      const v = m.id || m.display_name;
      if (v) stdinModel = String(v);
    } else {
      const v = String(m).trim();
      if (v) stdinModel = v;
    }
  }

  const model      = stdinModel !== null ? stdinModel : resolveCascadeModel(cwd);
  const modelClass = classifyModel(model);

  // ── Persistent session state ───────────────────────────────────────────────
  // Write a state file so other hooks can read the model class for this session
  // without re-resolving settings.
  try {
    const stateDir = path.join(os.tmpdir(), 'claude-model-guard');
    fs.mkdirSync(stateDir, { recursive: true });

    const rawSid = (input && input.session_id) != null ? String(input.session_id) : 'unknown';
    const sid    = rawSid.replace(/[^A-Za-z0-9_-]/g, '_');
    const stateFile = path.join(stateDir, `${sid}.state.json`);
    const stateData = JSON.stringify({
      session_id:  rawSid,
      model_class: modelClass,
      cwd,
      written_at:  Date.now(),
    });
    const tmpFile = stateFile + '.tmp';
    fs.writeFileSync(tmpFile, stateData, 'utf8');
    fs.renameSync(tmpFile, stateFile);

    // Prune state files older than 48 h.
    try {
      const cutoff = Date.now() - 48 * 60 * 60 * 1000;
      for (const entry of fs.readdirSync(stateDir)) {
        if (!entry.endsWith('.state.json')) continue;
        const fp = path.join(stateDir, entry);
        try {
          const st = fs.statSync(fp);
          if (st.mtimeMs < cutoff) fs.unlinkSync(fp);
        } catch (_) { /* skip unreadable/already-gone entries */ }
      }
    } catch (_) { /* prune failure is non-fatal */ }
  } catch (_) { /* state write failure must never affect hook output */ }

  const parts = [];

  // ── WORKFLOW OPT-IN block ──────────────────────────────────────────────────
  // Injected on every model class and every source — the Workflow tool re-reads
  // its opt-in per session, and compact/resume drop it along with the rest.
  parts.push(WORKFLOW_OPT_IN);

  // Haiku sessions: opt-in only — no orchestration policy overhead for a worker
  // model, which takes direction from its dispatch brief instead.
  if (modelClass === 'haiku') {
    emit(parts);
    process.exit(0);
  }

  // ── POLICY block ───────────────────────────────────────────────────────────
  // Injected on ALL sources (compact/resume lose context and need re-anchoring).
  // Opus, Fable and Sonnet get the same single-loop policy; unknown adds a model note.
  if (SESSION_LABEL[modelClass]) {
    parts.push(`SESSION_MODEL_GUARD policy — ${SESSION_LABEL[modelClass]} session: ` + SINGLE_LOOP);
  } else {
    // unknown — model set via CLI flag or fresh install
    parts.push(
      `SESSION_MODEL_GUARD: The session model could not be read from settings (started via CLI` +
      ` flag or fresh install). Whatever the model: ` + SINGLE_LOOP
    );
  }

  emit(parts);
  process.exit(0);

} catch (_) {
  // Any unexpected error: silent exit — never crash the session.
  process.exit(0);
}
