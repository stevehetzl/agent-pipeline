# AGENTS.md

The single source of truth for coding agents in this repo (Claude Code, Codex, Cursor and
others). `CLAUDE.md` only imports this file. Fill in the sections marked _TODO_.

## What this is

_TODO: what __NAME__ is, its stack, and how its folders are laid out._

## Commands

_TODO: install, run, test, build, lint._ The agents check their work with:

__CHECKS__

## Rules

- Never commit secrets, keys, tokens or real connection strings.
- Stay in scope: a bug or follow-up found on the way becomes a new issue, not part of the branch.
- Never weaken a check (skip a rule, delete a test) to make it pass.
- No AI attribution in commits or PRs (no `Co-Authored-By`, no "Generated with").
- _TODO: anything else every change here must respect._

## How work is tracked

- Every change has an issue, in priority order on the board (__BOARD_URL__). Title in the
  imperative; a body with context, scope and a "**Done when**" checklist; a type label (`bug`,
  `enhancement`, `chore`, `documentation`, `security`).
- Branch `<issue>-<slug>`, open a PR with `Closes #<issue>`.

### The cloud agent ([agent-pipeline](https://github.com/stevehetzl/agent-pipeline))

- The owner labels an issue `agent`; the queue starts the implement workflow on it, one at a
  time. The agent branches, changes, checks, and opens a PR labelled `agent-pr`.
- Claude reviews every PR (`review-ok` or `review-changes`); revise answers or fixes findings;
  repair fixes failed CI; resolve merges the default branch into conflicting PRs; auto-merge
  merges once CI passed and the review said `review-ok`. A PR touching a held path (e.g.
  `.github/`) gets `needs-owner`; `hold` keeps any PR for the owner.
- `agent-stuck` means it needs the owner; `agent-found` issues are follow-ups an agent filed.
- An issue that needs another one done first says so on a line of its body:
  `Blocked by #12` (or `Blocked by owner/repo#12, #13`). The queue skips it while any of them
  is open and starts it once they close; the agent adds the line itself when it finds an
  unmerged dependency, so the issue waits rather than going `agent-stuck`.
- An agent can push `.github/workflows/` only for an issue labelled `workflows`. Start the
  issue's body with `Changes .github/workflows/.` and the queue adds the label; the PR then waits
  for the owner (`needs-owner`). Agents never add the label themselves.
- An issue an agent can't do (it needs the owner's Mac, say) starts with `Needs a local session`:
  the queue gives it to the owner (`you`).
- Resolve also keeps the owner's own PRs free of conflicts (`owner_prs`); `no-resolve` on a PR
  leaves it alone.
- Write issues for the agent with everything it needs in the body: it can't ask.
- The agents' settings are the `with:` inputs of the callers in `.github/workflows/`.
