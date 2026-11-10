## Workflow

**For any change request, follow `.claude/rules/workflow.md`.** Work in one main loop — read, plan
(`.claude/plans/<slug>.md` for multi-step work), edit, run the checks and verify yourself. Spawn
only for a context reason: a fork when the work needs this conversation's context, Haiku `Explore`
to locate things in an unknown scope (it returns paths, not conclusions), a Workflow of fresh
workers for independent parallel parts (`haiku` for verbatim edits, `sonnet` for well-specified
coding, the session model for judgment), or black-box verification (`testing-coder` red tests from
the plan for planned multi-file work; Codex only when the user says "use codex").

Agents in `.claude/agents/`:
{{AGENT_LIST}}

The architects are on-demand (a separate design pass when asked); the coders are for parallel
fan-out, not sequential work. Verify with {{VERIFY_COMMANDS}}.
