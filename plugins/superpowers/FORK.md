# Fork metadata

**Upstream:** obra/superpowers (`superpowers@claude-plugins-official`)  
**Upstream version:** 7.0.2  
**Fork version:** 7.0.2-fork.1

This fork keeps only the skills that fit the single-loop setup (`docs/single-loop-setup.md`). It
has no session injection: Claude Code lists the skills and loads each one from its `description`.

## Kept skills (7.0.2 content)

`brainstorming`, `systematic-debugging`, `test-driven-development`,
`verification-before-completion`, `receiving-code-review`, `using-git-worktrees`,
`finishing-a-development-branch`.

## Local diff surface

- `skills/brainstorming/SKILL.md` — modified:
  - `description`: triggers on a request to brainstorm or on open design work, not on every change.
  - "Before you start implementing" step 4 and the last paragraph of the gate: the step after
    approval is the project's plan file (`.claude/plans/<slug>.md` by default), not
    `superpowers:writing-plans`.
  - "Where it goes": the design doc is `.claude/plans/<topic>-design.md`, not committed.
  - The `<HARD-GATE>` wrapper tags are replaced by a `## The Gate` heading.
- `skills/test-driven-development/SKILL.md` — modified:
  - `description` excludes config files, docs and prompt/Markdown changes.
  - Iron Law wording (prompt audit 2026-11-25): the "Delete it. Start over. No exceptions" block is
    one paragraph that says to set the code aside and rebuild it from a failing test, and to ask
    before removing the user's code. The "letter of the rules" line is removed.
- `skills/test-driven-development/writing-good-tests.md` — modified: the pointer to
  `superpowers:writing-skills` is removed.
- `skills/verification-before-completion/SKILL.md` — modified (prompt audit): the "letter of this
  rule" line is removed; "Skip any step = lying" is "If you skip a step, the claim is unverified -
  say so instead of making it."
- `skills/systematic-debugging/SKILL.md` — modified (prompt audit): the "letter of this process"
  line is removed; "You MUST complete each phase" is "Complete each phase".
- `skills/receiving-code-review/SKILL.md` — modified (prompt audit): "(explicit instruction-file
  violation)" is "(performative agreement)".
- `skills/using-git-worktrees/SKILL.md` — modified: "MUST verify directory is ignored" is "Verify
  directory is ignored".
- `skills/brainstorming/scripts/stop-server.sh` — modified: resolves the session dir with
  `realpath` before the `/tmp/` prefix check, so `/tmp/../x` and symlinks cannot trigger `rm -rf`
  outside `/tmp`; `/tmp` itself is never deleted.
- Calm wording (no shouting) — modified: all-caps emphasis words (`MUST`, `NEVER`, `ANY`, `STOP`,
  `BEFORE`, …) and the all-caps Iron Law lines are in normal case in every `skills/*/SKILL.md`,
  `systematic-debugging/root-cause-tracing.md` and `test-driven-development/writing-good-tests.md`.
  Each instruction is kept. Step labels (`RUN:`, `READ:`, `EVALUATE:`), acronyms and the example
  files (`condition-based-waiting*`, `defense-in-depth.md`) keep the upstream text.
- `.claude-plugin/plugin.json` — modified: fork `version` and `description`.
  `.claude-plugin/marketplace.json` — modified: fork `version`.
- Removed skills: `using-superpowers`, `writing-plans`, `executing-plans`,
  `subagent-driven-development`, `requesting-code-review`, `dispatching-parallel-agents`,
  `writing-skills`, `diagnosing-superpowers`. They are a role pipeline (plan → implementer →
  reviewer) or they repeat what the single-loop rules, the Workflow tool and the after-task review
  already do.
- Removed `hooks/` — no SessionStart injection.
- Pruned from upstream: `README.md`, `tests/`, `docs/`, `scripts/`, `assets/`, `index.js`,
  `gemini-extension.json`, `AGENTS.md`, `GEMINI.md`, `RELEASE-NOTES.md`, `CODE_OF_CONDUCT.md`,
  `package.json`. Without `package.json` the brainstorming visual companion shows its version as
  "unknown"; this has no other effect.

## Re-sync procedure

1. Read the upstream `RELEASE-NOTES.md` for the versions since the one recorded above.
2. Replace each kept skill directory with the upstream directory.
3. Re-apply the modifications listed under "Local diff surface" (descriptions, plan handoff,
   prompt-audit rewrites, `stop-server.sh` guard).
4. Re-apply the calm wording: run the caps grep
   (`grep -rnE "\b(IMPORTANT|MUST|NEVER|ALWAYS|CRITICAL|MANDATORY|EXTREMELY|ABSOLUTELY|BEFORE|NOT|ONLY|ANY|STOP|FIRST|LAST|ALL|EACH|THIS)\b"`)
   over the files listed above and rewrite the hits in normal case. Keep dot-graph node names
   identical in every place they occur.
5. Search the kept skills for the names of the removed skills and for `docs/superpowers`. Patch
   each new reference.
6. Check the result: `diff -r` against the upstream skill directories shows only the differences
   listed above.
7. Copy the upstream `.claude-plugin/plugin.json` and `.claude-plugin/marketplace.json`, then set
   the fork version in both (for example `7.1.0-fork.1`) and the fork description in `plugin.json`.
8. Set the same version for `superpowers` in the root `.claude-plugin/marketplace.json` and update
   the version recorded above.
