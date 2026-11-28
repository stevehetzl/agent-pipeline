# AGENTS.md

Instructions for coding agents in this repo. `README.md` says what it is.

## What this is

Reusable GitHub Actions workflows (`.github/workflows/*.yml` with `on: workflow_call`) for repos
whose issues are worked by Claude agents, and a bootstrap that sets such a repo up. The source is
InvokeDB's automation (`~/dev/invokedb/.github/workflows/`, described in its `AGENTS.md`, "How
work is tracked" and "The cloud agent"); lessons learned there are in `~/dev/invokedb/docs/HANDOFF.md`
("The cloud agent's queue", "GitHub Actions gotchas"). Read those before changing a workflow.

The first repo to use it is agent-evals (`~/dev/agent-evals`); InvokeDB switches over last.

## Rules

- **The repo is public.** Never commit secrets; workflows name secrets, never hold them.
- Nothing here may be specific to one repo: a repo's check commands, held paths, board number,
  labels and deploy workflow are inputs, with InvokeDB's values as the reference.
- Callers pin a tag (`@v1`), never `@main`, so a bad change can't break every repo at once.
  Tag only after a change has run in at least one repo.
- `claude-code-action` trades the job's OIDC token for the Claude app's token on Anthropic's
  server, which refuses a workflow that isn't on the default branch
  (`workflow_not_found_on_default_branch`). **It works from a reusable workflow in this repo
  called by another repo** (checked 2026-11-28, #1: agent-evals' `pipeline-probe.yml` → `probe.yml`
  here, "App token successfully obtained"), with both files on their default branches. The caller
  needs `id-token: write` and the Claude app installed on its repo; the caller passes
  `CLAUDE_CODE_OAUTH_TOKEN` (secrets are per repo; nothing reads one back).
- Every change has an issue on the board (https://github.com/users/stevehetzl/projects/3); branch
  `<issue>-<slug>`, PR with `Closes #N`. No Claude attribution in commits or PRs.
