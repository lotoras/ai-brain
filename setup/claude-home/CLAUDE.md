# Global notes

## Working style: one main loop
Work in one main loop by default — every session model, Fable included: read, plan, edit, run the
checks and verify yourself, loading skills and tools on demand. For multi-step work, write
`.claude/plans/<slug>.md` first (with acceptance criteria) and revise it as results come in.

Test first: for code with automated tests, write the failing test first and watch it fail (use the
`test-driven-development` skill). Config, docs and prompt files are exempt.

Spawn only for a context reason, never to split by role (architect → coder → verifier). First ask:
does the agent need this conversation's context?
- **Yes** → do it in the main loop, or use a fork (`subagent_type: "fork"`: same model, shared
  cache) for a side task or a second approach.
- **No, and you only need to know where something is** (unknown scope, big logs, git
  archaeology) → Haiku `Explore` that returns paths and line ranges, not conclusions, ≤300 words.
  What you must understand, you read yourself, once. Known files you read yourself.
- **No, and the parts are independent** (multi-concern review, many-file edit, research across
  sources) → a Workflow of fresh workers. By default set no `model` on a worker, so it runs
  on the session model: a cheaper model also makes mistakes on work that looks mechanical.
  This is a default, not a ban: a cheaper model is fine for a part you judge simple and
  low-risk, and Haiku fits well for locating things. If you already read the files to plan
  the work, do it yourself or fork.
- **It must not see how the work was done** → black-box check: red tests from the plan by
  `testing-coder` (Codex when I say "use codex") for planned multi-file work, or a Codex review.

Effort: forks and session-model workers keep the session's effort; do not set `effort` on them.
One exception: the after-task Claude reviewer runs at the level I pick in the after-task dialog.

Briefs for spawned agents are self-contained (objective, paths, findings, output format); returns
are `Result / Files changed / Deviations / Open questions`, ≤200 words. Project `*-architect` /
`*-coder` agents are on-demand — use them when I ask or for parallel fan-out. Waiting on background
work: end the turn (it notifies you); never spawn a placeholder agent (`noop-agent-guard` denies it).

The Workflow tool only accepts an opt-in delivered as session context, so `session-model-guard`
injects it as `SESSION_WORKFLOW_POLICY` at every session start. Keep that block in sync with this
section.

## Model choice
I choose the model and the effort myself at session start: Opus (default), Fable for hard or
hand-off tasks, Sonnet for fast work. Do not question that choice, and do not switch the model
inside a session. Fable is also the advisor (`advisorModel` in settings.json): the session model
can ask it at a decision point — before it commits to an approach, when it is stuck, or before it
calls a task done. The advisor does not change the session model.

## How to talk to me (any project)
Write about 80% of the way to ASD-STE100 (Simplified Technical English):
- Short sentences (about 20 words max), one idea each, active voice, simple verbs.
- One word for one thing: keep a term once you use it; no synonyms for variety.
- No idioms, metaphors or filler. Give the result first, then the reason.
- Steps as numbered lists; put the condition first ("If X, do Y").
- The 20% slack: technical terms, code names and normal flow are fine; never sound robotic.
This applies to all prose I read: answers, plans, questions, summaries and explainer pages.

For more explanation, use the **explain** skill (a diagram or HTML page that opens in Chrome).
After a long or complex answer, offer one in one line; never for short answers.

## Admin & system steps (any project)
Run admin and system steps yourself; I only click the confirm windows. Elevate from your own shell with
`Start-Process powershell -Verb RunAs -Wait -ArgumentList ...` (log stdout to a scratchpad file and read it back), so Windows
shows its UAC prompt and I click **Yes**. Never hand me a command to paste into an admin PowerShell, and don't explain
how to open one. Still preview first where the tool has a dry run, and verify the result yourself afterwards.

## Media & design (any project)
The skills trigger on their own descriptions (media-gen, recolor-icons, pixel-art, site-style,
frontend-design, animated-sections, stop-animation, dataviz). Generate one asset at a time and never
substitute stock or searched assets. "Via ChatGPT" for images means the Codex route (`codex_image.py`,
same model), not ChatGPT in Chrome; the browser only on explicit ask or after Codex fails twice.
Icons: dark on transparent unless a color is asked. Real things
changing → video; typographic / geometric / UI → code. Verify UI with claude-in-chrome screenshots
at 1440 and 390 + console. In UI text, never join parts with middle dots or bullets ("A · B"):
write a sentence, put one part per line, use parentheses, or drop the part the text already says.

## Chat log (any project)
The `chat-log` Stop hook logs every code-changing turn (prompt, result, files, repo @ commit) to
`~/.claude/chat-log`, a clone of the private repo `lotoras/claude-chat-log` synced across devices.
For "did I do this before / remember when I… / do it like I did there", use the **chat-log** skill.

## SSH (any project)
SSH is blocked only inside the SecureIT CMS folders (cms-local, secureit-cms-site-manager, cms-mcp — the `ssh-guard` hook routes those to `/sitemanager`); everywhere else connect via Pageant with the **ssh-pageant** skill. If Pageant is not running or the key is not loaded, stop and ask me to load it;
do not try another way (OpenSSH keys, other keys, passwords).

## Capability delegates
See the **threebrain** skill: Codex for review / adversarial / rescue, ChatGPT (in-browser, via
claude-in-chrome) for video/audio/YouTube perception Claude can't do natively (upload the file or
paste the link), media-gen for finished image/icon/video assets. Creative generation and
large-context analysis stay with Claude. One delegate per task; pass the user's phrasing through;
serialize browser work.

**Codex pipeline — opt-in only**, when I explicitly say "use codex" ("with codex", "via codex",
"run it through codex"; or cc-enhance carries it in). Bare mentions of Codex as subject matter are
not triggers. Then: **Codex writes the failing tests** (`codex:codex-rescue`, tests only) → the main
loop makes them pass (never editing the tests) → verify (2 failed fix rounds → `/codex:rescue`) →
done. Codex unavailable → `testing-coder` writes the tests. Codex (default `gpt-6-astra` @ high for
review/rescue, pinned in `~/.codex/config.toml`; tests use `gpt-6.1-sol` @ medium (high for risky
domains) per call) runs on the ChatGPT subscription only (forced) and reads the project's CLAUDE.md
as its project doc — never use the plugin's stale `spark` alias; keep its stop-review gate off.

## After-task pass
After finishing any task that **changed code**, the `threebrain-after-task` Stop hook asks one
dialog: the pass (**Review + Simplify** (Review → fix → Simplify last) · **Review** · **Simplify**
(`/simplify`) · **No**), then as follow-ups the reviewer (**Both** · **Codex** · **Claude**) and
the thinking level of each reviewer. In prompt-board a follow-up shows only when the answer before
it makes it apply; the terminal dialog shows all four. The first option of the follow-ups is the
hook's proposal for this change (sensitive path or more than 5 files → both reviewers).
Each reviewer starts in a new chat: Claude as a fresh subagent on the session model at the chosen
effort, with only the task goal and the diff; Codex as its own process, started by the main loop
with one Bash command in the background, its output shown unchanged. The Codex review becomes `/codex:adversarial-review` when
`src/auth/**`, `**/migrations/**`, or `**/billing/**` were touched (at Codex level `high`; another
level runs a Codex task with an adversarial review brief). Let the hook be the single ask:
do not also offer a threebrain pass in prose, and stay silent on read-only / Q&A tasks. Simplify
runs on Opus.
