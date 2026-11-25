# Fork metadata

**Upstream:** obra/superpowers via superpowers-marketplace  
**Upstream version:** 5.1.0  
**Fork version:** 5.1.0-fork.5

## Local diff surface

- `hooks/session-start` — modified: injects CONDENSED.md for every model (SKILL.md only as a fallback when CONDENSED.md is missing); no model detection.
- `skills/using-superpowers/CONDENSED.md` — added: token-efficient version of the using-superpowers skill, injected on every model.
- Subagent dispatch points — modified: an explicit `model:` line under each `Task tool (general-purpose):` header and a senior role line in `subagent-driven-development/{implementer,spec-reviewer,code-quality-reviewer}-prompt.md`, `requesting-code-review/{SKILL.md,code-reviewer.md}`, `writing-plans/plan-document-reviewer-prompt.md`, `brainstorming/spec-document-reviewer-prompt.md`; haiku/sonnet/opus tier names in `subagent-driven-development/SKILL.md` (Model Selection, BLOCKED).
- `skills/brainstorming/scripts/stop-server.sh` — modified: resolves the session dir with `realpath` before the `/tmp/` prefix check, so `/tmp/../x` and symlinks cannot trigger `rm -rf` outside `/tmp`; `/tmp` itself is never deleted.
- Calm wording (no shouting) — modified: all-caps emphasis words, pressure sentences ("not negotiable", "No exceptions.", "1% chance") and shouting wrapper tags (`<EXTREMELY-IMPORTANT>`, `<HARD-GATE>`) are rewritten in normal case in every `skills/*/SKILL.md`, `using-superpowers/CONDENSED.md`, `subagent-driven-development/{implementer,spec-reviewer}-prompt.md`, `systematic-debugging/root-cause-tracing.md`, `test-driven-development/testing-anti-patterns.md`, `writing-skills/testing-skills-with-subagents.md`; `hooks/session-start` wraps the injected text in `<superpowers>` instead of `<EXTREMELY_IMPORTANT>`. Each instruction is kept. Example, test-scenario and creation-log files keep the upstream text.
- Pruned from upstream: `tests/`, `docs/plans/`, `scripts/`, `assets/`, `gemini-extension.json`, `AGENTS.md`, `GEMINI.md`, `RELEASE-NOTES.md`, `CODE_OF_CONDUCT.md`, `package.json`.

## Re-sync procedure

1. Copy the new upstream version from the marketplace cache over `plugins/superpowers/` (all files).
2. Re-apply the `hooks/session-start` patch (the content-file selection block — CONDENSED.md with SKILL.md fallback — replacing the hardcoded SKILL.md read).
3. Keep `skills/using-superpowers/CONDENSED.md` — upstream will not have it.
4. Re-apply the model/seniority lines at the subagent dispatch points listed above.
5. Re-apply the calm wording: run the caps grep (`grep -rnE "(IMPORTANT|MUST|NEVER|ALWAYS|CRITICAL|MANDATORY|EXTREMELY|ABSOLUTELY|BEFORE|NOT|ONLY|ANY|STOP|FIRST|LAST)"`) over the files listed above and rewrite the hits in normal case.
6. Update the upstream version recorded above and bump fork patch version (e.g. `5.2.0-fork.1`).
7. Update `plugins/superpowers/.claude-plugin/plugin.json` version accordingly.
