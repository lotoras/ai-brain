'use strict';
/*
 * lib/transcript.js — transcript helpers shared by the Stop hooks
 * (threebrain-after-task.js, chat-log.js). Node built-ins only; every helper is
 * fail-silent (a missing or unreadable file reads as "nothing found").
 *
 * "Changed code" means a mutating tool_use (Edit / Write / MultiEdit / NotebookEdit) with at
 * least one target path outside Claude's per-session scratchpad
 * (<tmp>/claude/<project>/<session uuid>/scratchpad/...). Scratchpad files and loose files in an
 * OS temp folder (directly in it, or under its `claude/` subfolder) are throwaway (explainer
 * pages, probes, helper scripts), so a write that only goes there is not a code change.
 *
 * Shell edits (sed -i, heredocs, scripts run by Bash / PowerShell) count too, see shellMutation():
 *   1. Claude Code records the project files a Bash command changed in its result
 *      (`toolUseResult.bashEditDiff`: files[].filePath, capped, and the full changedFiles).
 *      The command may not be the author, because a parallel session can edit the same folder at
 *      that moment. So a command that neither writes nor runs a program or script does not count.
 *      Two cases need more proof: a `shared` diff (Claude Code saw another session in the folder)
 *      and a command in which git moves files (pull, merge, checkout, ...). There a file counts
 *      only if the command writes and names it.
 *   2. No usable diff (another checkout, PowerShell, a background command): a file that a writing
 *      command names counts if it was modified after the command started and is a file of a git
 *      repository that git does not ignore.
 *
 * Subagent turns are NOT in the main transcript. They live in
 *   <dir of transcript_path>/<transcript basename without .jsonl>/subagents/agent-<agentId>.jsonl
 * next to an agent-<agentId>.meta.json (background Bash tasks have no meta file).
 */

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const MUTATING_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);
// Claude's per-session scratchpad (<tmp>/claude/<project>/<session uuid>/scratchpad/...).
const SCRATCHPAD = /\/claude\/[^/]+\/[0-9a-f-]{36}\/scratchpad\//i;
// A throwaway file in an OS temp folder: directly in the folder, or under its `claude/` subfolder
// (Windows per-user and system temp, POSIX /tmp, the macOS per-user temp). A deeper path is not
// matched: a test repository can live in a temp subfolder and its edits are real.
const OS_TEMP = /((^|\/)(AppData\/Local\/Temp|Windows\/Temp)|^\/(tmp|var\/tmp|private\/tmp)|\/var\/folders\/[^/]+\/[^/]+\/T)\/(claude\/.*|[^/]+)$/i;
// Agent ids end up in a file name: accept only plain id characters (no path separators).
const SAFE_AGENT_ID = /^[A-Za-z0-9_.-]+$/;

const SHELL_TOOLS = new Set(['Bash', 'PowerShell']);
// Coarse sign that a command writes files. Never enough alone: a changed file must back it up.
const WRITES = new RegExp([
  '\\b(sed|perl)\\s+(-\\S+\\s+)*-\\w*i', '\\b(tee|cp|mv|rm|touch|patch)\\s', '\\bgit\\s+(apply|mv|rm)\\b',
  '\\b(Set|Add|Clear)-Content\\b', '\\bOut-File\\b', '\\b(New|Copy|Move|Remove|Rename)-Item\\b',
  'write_?(text|bytes|file|all)', '\\.write\\(', '\\s--(write|fix)\\b',
  '(^|[^-=<>&\\d])>>?\\s*(?!&|/dev/|\\$null)[^\\s>]'
].join('|'), 'im');
// A command that runs an interpreter, a package tool or a script: it can write without a sign of it.
const RUNS = /(^|[\s;&|("'/\\])(python3?|py|node|npm|npx|pnpm|yarn|bun|php|composer|artisan|pint|cargo|rustfmt|dotnet|make|ruff|black|prettier|bash|sh)(\.exe)?["']?\s|\.(ps1|bat|cmd|sh)\b/im;
// git commands that put other people's (or older) content into the working tree.
const GIT_MOVES = /\bgit\b[^\n;|&]*\s(checkout|switch|restore|reset|pull|merge|rebase|stash|cherry-pick|revert|am|worktree)\b/;

// The record's plain text: the string content, or all text blocks joined.
function textOf(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content.map(function (p) {
      return p && p.type === 'text' && typeof p.text === 'string' ? p.text : '';
    }).join('\n');
  }
  return '';
}

// User content that carries typed text: plain-string content, or an array with a
// real text block (e.g. a message with an attachment) — NOT only tool_result blocks.
function isTypedTurn(content) {
  return typeof content === 'string'
    || (Array.isArray(content) && content.some(function (p) { return p && p.type === 'text'; }));
}

// A real user prompt: a non-isMeta user record with typed text. Skill bodies and Stop-hook
// feedback are isMeta, so they never end a lookback window.
function isPrompt(rec) {
  return !!rec && rec.type === 'user' && !rec.isMeta && isTypedTurn(rec.message && rec.message.content);
}

function throwaway(p) { return SCRATCHPAD.test(p) || OS_TEMP.test(p); }

// A mutating tool_use that touches at least one file that is not throwaway (see the header; a
// call with no path counts). Pushes those target paths (file_path / notebook_path,
// `\` → `/`).
function projectMutation(part, paths) {
  if (!part || part.type !== 'tool_use' || !MUTATING_TOOLS.has(part.name)) return false;
  const inp = part.input || {};
  let any = false, kept = false;
  [inp.file_path, inp.notebook_path].forEach(function (p) {
    if (typeof p !== 'string' || !p) return;
    any = true;
    p = p.replace(/\\/g, '/');
    if (!throwaway(p)) { kept = true; paths.push(p); }
  });
  return !any || kept;
}

// Remember the bashEditDiff of a shell result: diffs[<tool_use id>] = diff.
function collectShellDiff(rec, diffs) {
  const diff = rec && rec.toolUseResult && rec.toolUseResult.bashEditDiff;
  const content = rec && rec.message && rec.message.content;
  if (!diff || !Array.isArray(content)) return;
  content.forEach(function (p) { if (p && p.type === 'tool_result' && p.tool_use_id) diffs[p.tool_use_id] = diff; });
}

// Folders a command works in: the record's cwd, then every literal `cd` / `Set-Location` / `git -C`.
function shellDirs(cwd, command) {
  const dirs = [cwd];
  const re = /(?:\b(?:cd|pushd|Set-Location)|\bgit\s+-C)\s+(?:-(?:Literal)?Path\s+)?(?:"([^"\n]+)"|'([^'\n]+)'|([^\s;&|"')]+))/g;
  let m;
  while ((m = re.exec(command)) !== null) {
    const dir = nativePath(m[1] || m[2] || m[3]);
    if (dir && dir.indexOf('$') === -1) dirs.push(path.resolve(dirs[dirs.length - 1], dir));
  }
  return Array.from(new Set(dirs));
}

// Git Bash drive paths (/c/x) as Windows paths; '' for a network path (a stat there can hang).
function nativePath(p) {
  if (/^[\\/]{2}/.test(p)) return '';
  return process.platform === 'win32' ? p.replace(/^\/([A-Za-z])(?=\/|$)/, '$1:/') : p;
}

// Is `file` in a git repository and not ignored by it? Cached per file.
const repoFiles = new Map();
function isRepoFile(file) {
  if (!repoFiles.has(file)) {
    let ok = false;
    if (!/[\\/]\.git[\\/]/.test(file)) {
      // 1 = in a repository and not ignored; 0 = ignored; 128 = no repository.
      ok = spawnSync('git', ['check-ignore', '-q', '--', file],
        { cwd: path.dirname(file), timeout: 3000, windowsHide: true, stdio: 'ignore' }).status === 1;
    }
    repoFiles.set(file, ok);
  }
  return repoFiles.get(file);
}

// Files a command names that were modified at/after `since` (ms epoch) and belong to a repository.
function namedFilesWritten(command, cwd, since) {
  if (!cwd || isNaN(since)) return [];
  const names = new Set();
  const re = /"([^"\n]+)"|'([^'\n]+)'|([^\s"'`<>|;&(),=]+)/g;
  let m;
  // Bare words first-come; quoted names are also split at the quotes, so a stray quote in a heredoc
  // cannot hide the names after it.
  while ((m = re.exec(command)) !== null) {
    names.add(m[1] || m[2] || m[3]);
    if (!m[3]) re.lastIndex = m.index + 1;
  }
  const dirs = shellDirs(cwd, command);
  const found = new Set();
  names.forEach(function (name) {
    const p = name.length <= 300 && /\.\w{1,12}$/.test(name) ? nativePath(name) : '';
    if (!p) return;
    dirs.forEach(function (dir) {
      const file = path.resolve(dir, p);
      try {
        const st = fs.statSync(file);
        if (st.isFile() && st.mtimeMs >= since && !throwaway(file.replace(/\\/g, '/')) && isRepoFile(file)) found.add(file);
      } catch (_) { /* not a file */ }
    });
  });
  return Array.from(found);
}

// A Bash / PowerShell tool_use that changed project files (see the header). `rec` is the assistant
// record that holds `part`, `diffs` comes from collectShellDiff(). Pushes the changed paths.
function shellMutation(part, rec, diffs, paths) {
  try {
    if (!part || part.type !== 'tool_use' || !SHELL_TOOLS.has(part.name)) return false;
    const command = part.input && part.input.command;
    if (typeof command !== 'string') return false;
    const diff = diffs[part.id] || {};
    const writes = WRITES.test(command);
    let files = (Array.isArray(diff.files) ? diff.files.map(function (f) { return f && f.filePath; }) : [])
      .concat(Array.isArray(diff.changedFiles) ? diff.changedFiles : [])
      .filter(function (p) { return typeof p === 'string' && p; })
      .map(function (p) { return p.replace(/\\/g, '/'); })
      .filter(function (p) { return !throwaway(p); });
    if (diff.shared || GIT_MOVES.test(command)) {
      files = files.filter(function (p) { return writes && command.indexOf(path.posix.basename(p)) !== -1; });
    } else if (!writes && !RUNS.test(command)) {
      files = [];
    }
    if (!files.length && writes) {
      files = namedFilesWritten(command, rec.cwd, Date.parse(rec.timestamp))
        .map(function (p) { return p.replace(/\\/g, '/'); });
    }
    paths.push(...new Set(files));
    return files.length > 0;
  } catch (_) { return false; }
}

// <dir of transcript>/<session>/subagents/<name>
function subagentPath(tpath, name) {
  return path.join(path.dirname(tpath), path.basename(tpath, '.jsonl'), 'subagents', name);
}

// True only for a real subagent: it has an agent-<id>.meta.json next to its transcript.
// Background Bash tasks also emit <task-notification>/<task-id> but have no such file.
function isAgent(tpath, id) {
  try { return SAFE_AGENT_ID.test(id) && fs.existsSync(subagentPath(tpath, 'agent-' + id + '.meta.json')); }
  catch (_) { return false; }
}

// Subagent ids named by <task-id> in a <task-notification> text (Bash task ids filtered out).
function notifiedAgentIds(tpath, text) {
  const ids = [];
  const re = /<task-id>([^<]+)<\/task-id>/g;
  let m;
  while ((m = re.exec(text)) !== null) {
    const id = m[1].trim();
    if (isAgent(tpath, id)) ids.push(id);
  }
  return ids;
}

// Read one subagent transcript and report its project mutation at/after `since`
// (ms epoch; NaN = no boundary, count all). Missing/unreadable file -> nothing.
function scanSubagent(tpath, agentId, since, paths) {
  let found = false;
  try {
    const file = subagentPath(tpath, 'agent-' + agentId + '.jsonl');
    const lines = fs.readFileSync(file, 'utf8').split('\n');
    const diffs = {};
    const shells = []; // [part, rec]: a shell call is judged with its result, which comes later
    for (const line of lines) {
      if (!line || !line.trim()) continue;
      let rec;
      try { rec = JSON.parse(line); } catch (_) { continue; }
      const c = rec && rec.message && rec.message.content;
      collectShellDiff(rec, diffs);
      if (!rec || rec.type !== 'assistant' || !Array.isArray(c)) continue;
      if (!isNaN(since)) {
        const t = Date.parse(rec.timestamp);
        if (isNaN(t) || t < since) continue; // unknowable age -> don't count (allow-list)
      }
      for (const part of c) {
        if (projectMutation(part, paths)) found = true;
        else shells.push([part, rec]);
      }
    }
    shells.forEach(function (s) { if (shellMutation(s[0], s[1], diffs, paths)) found = true; });
  } catch (_) { /* missing subagent file: nothing to add */ }
  return found;
}

module.exports = {
  SAFE_AGENT_ID, textOf, isPrompt, projectMutation, collectShellDiff, shellMutation,
  subagentPath, isAgent, notifiedAgentIds, scanSubagent
};
