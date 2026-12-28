# AGENTS.md

Instructions for coding agents in this repo. `README.md` says what it is.

## What this is

Reusable GitHub Actions workflows (`.github/workflows/*.yml` with `on: workflow_call`) for repos
whose issues are worked by Claude agents, and a bootstrap that sets such a repo up. The source is
InvokeDB's automation (`~/dev/invoke-db/.github/workflows/`, described in its `AGENTS.md`, "How
work is tracked" and "The cloud agent"); lessons learned there are in the owner's notes,
`~/dev/workspace/projects/invoke-db/INVOKE_DB_HANDOFF.md` ("The cloud agent's queue", "GitHub Actions
gotchas"; private, so not visible to agents in Actions). Read those before changing a workflow.

The first repo to use it is agent-console (`~/dev/agent-console`, called agent-evals until 2026-11-29); InvokeDB switches over last.

## Rules

- **The repo is public.** Never commit secrets; workflows name secrets, never hold them.
- Nothing here may be specific to one repo: a repo's check commands, held paths, board number,
  labels and deploy workflow are inputs, with InvokeDB's values as the reference.
- Callers pin a tag (`@v1`), never `@main`, so a bad change can't break every repo at once.
  Tag only after a change has run in at least one repo.
- `claude-code-action` trades the job's OIDC token for the Claude app's token on Anthropic's
  server, which refuses a workflow that isn't on the default branch
  (`workflow_not_found_on_default_branch`). **It works from a reusable workflow in this repo
  called by another repo** (checked 2026-11-28, #1: agent-console's `pipeline-probe.yml` → `probe.yml`
  here, "App token successfully obtained"), with both files on their default branches. The caller
  needs `id-token: write` and the Claude app installed on its repo; the caller passes
  `CLAUDE_CODE_OAUTH_TOKEN` (secrets are per repo; nothing reads one back).
- Every change has an issue on the board (https://github.com/users/stevehetzl/projects/3); branch
  `<issue>-<slug>`, PR with `Closes #N`. No Claude attribution in commits or PRs.
- **Harness-agnostic** (the owner's rule): logic lives in plain scripts (`bin/`, Node, no npm
  packages) and Markdown playbooks (`.agents/skills/`), never in one agent's skill or plugin
  format. `CLAUDE.md` only imports this file.
- A change to a reusable workflow's inputs changes `templates/callers/` too (the bootstrap fills
  them); `npm test` checks every template fills with no placeholder left. Optional callers (only
  added with a bootstrap flag, e.g. triage with `--triage-label`) live in `templates/optional/`.
- **Who may queue work:** the agent queue starts an issue only if the owner added `agent`, or
  github-actions[bot] did on an agent-found bug or documentation issue (the latter since
  2026-12-26, the owner's call) the Claude app opened, or on an issue the
  triage workflow labelled `triaged`; never on a `security` issue. Widening this is the owner's
  call.
- **The queue doesn't trust GitHub's filtered issue list** (#20: it can be stale for 20+
  minutes): it adds issues labelled `agent` in the last 7 days from the repo's issue events and
  reads every candidate directly before starting it. Keep both when changing it.
- **`Blocked by #N`** (#21): a line in an issue's body (`owner/repo#N` for another repo) makes
  the queue skip it while N is open; an issue closing wakes the queue (the caller's
  `issues: closed` trigger). Implement adds the line when the agent stops on an unmerged
  dependency (it writes the refs to `.agent-out/blocked-by`), instead of `agent-stuck`.
- **Never ask an agent to write inside `.git`** (#36): Claude Code protects it and may refuse. What
  it reads may be there; what it writes goes to `.agent-out/`, which a step before it creates and
  excludes from git. `test/agent-output.test.mjs` checks every workflow's prompt.
- **A label added with the workflow token starts no workflow**, so a step that marks a PR
  `agent-stuck` must start the queue itself, as Revise does; otherwise the next issue waits for
  the schedule, which GitHub can delay by hours. Resolve doesn't yet: its callers would need
  `actions: write` first (a reusable workflow asking for more than its caller has fails to start).
- **`v1` is a moving tag**: after a fix has run in a repo on `@main` (or a branch), move it with
  `git tag -fa v1 -m "…" && git push -f origin v1`; a breaking change to inputs is `v2`.
- **The replay gate** (#14, owner's call 2026-11-29): before moving `v1` over a change to what
  the agents do (a reusable workflow's steps or prompts, a model, or after a big Claude Code
  release), replay agent-console's dataset with the candidate ref and compare it with the
  latest `v1` baseline with agent-console's **Replay** workflow (agent-console#202; about an
  hour for 8 cases):
  `gh workflow run replay.yml -R stevehetzl/agent-console -f label=<candidate> -f ref=<branch or sha> -f pr=<this repo's PR number>`.
  It replays, collects and judges, compares with the newest baseline, and posts a
  Claude verdict ("Safe to move `v1`" or what regressed) on the PR; the full comparison is in
  the run's summary and on `/evals/replay`. **Don't move `v1` if a case got worse** (a judge
  that passed now fails, or checks that passed now fail) unless the owner accepts it. After
  the move, don't replay again (owner's call, 2026-12-27): mark the replay that passed as the next
  baseline, in `~/dev/agent-console`, with `npm run replay:baseline -- --label <candidate>`. It
  refuses a replay of another commit than `v1`'s; `--without-commit` allows one that recorded
  none. Changes that don't change behaviour (docs, comments, `bin/`, `templates/`) move
  `v1` without a replay. Replays are started by hand only, never on a schedule (about 20 agent
  runs each, on the Claude subscription), and one at a time. The workflow uses agent-console's
  `SANDBOX_TOKEN` secret (it pushes workflow files to the private `pipeline-sandbox`); the
  fallback is `npm run replay -- --dataset replay-v1 --label <candidate> --ref <ref>` in
  `~/dev/agent-console`, with the owner's `gh` (it needs the `workflow` scope). First move
  through the gate: 2026-12-11 (`main-2026-12-11` against `v1-2026-12-10`). The runner rewrites the sandbox's `@v1` callers to `--ref` (and `model:` with `--model`) on
  each replay branch, so the callers need no `ref` or `model` input.

## Skills

Playbooks for any agent; read the matching one before the task.

| Skill         | Read it when you are about to…                                                    |
| ------------- | --------------------------------------------------------------------------------- |
| `new-project` | stand up a repo for the pipeline, or bring an existing one up to date (bootstrap) |
