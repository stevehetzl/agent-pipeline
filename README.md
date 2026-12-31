# agent-pipeline

Reusable GitHub Actions workflows and a bootstrap that set up a repo whose issues are worked by
Claude agents, end to end: a queue that takes issues in board order, an agent that implements
each one and opens a PR, a Claude review, revisions after it, repairs of failed CI, merge
conflicts resolved, auto-merge, CodeQL fixes and monthly dependency updates.

It comes out of [InvokeDB](https://github.com/stevehetzl/invoke-db), where these workflows were
built and run first, and every repo using it is measured by
[agent-console](https://github.com/stevehetzl/agent-console) (the work on every board, runs, cost, time to signal), live at
**https://agent-evals-app.vercel.app**.

## The workflows

Each is a reusable workflow in `.github/workflows/` (`on: workflow_call`). A repo keeps a short
caller per workflow in its own `.github/workflows/`, with the triggers, permissions,
concurrency and its settings (`with:`); copy them from [`templates/callers/`](templates/callers).

| Workflow       | What it does                                                                               | Caller runs on                                     |
| -------------- | ------------------------------------------------------------------------------------------ | -------------------------------------------------- |
| `agent-queue`  | Starts `implement` on the next `agent` issue, in board order, one at a time; waits on `Blocked by #N`; `Changes .github/workflows/` → `workflows`; `Needs a local session` → `you`; skips `in-session` (a chat session has it) | issue labelled or closed, `agent-stuck`/`you`/`in-session` removed, agent PR closed/labelled, workflow_run of Repair and Revise, schedule |
| `implement`    | The agent works one issue: branch, change, checks, PR labelled `agent-pr`                  | dispatch (`issue`), from the queue                 |
| `review`       | Claude reviews each PR (inline comments, the issue's "Done when"), labels the verdict      | pull_request                                       |
| `automerge`    | Merges a PR when CI passed and the review said `review-ok`; parks held paths `needs-owner` | workflow_run of CI and Review, push, dispatch      |
| `revise`       | Fixes or answers each finding of a `review-changes` review (at most 2 rounds), then `agent-stuck` and on with the queue | workflow_run of Review and CI, dispatch (`pr`)     |
| `repair`       | Fixes a failed CI/deploy/E2E run, or opens an issue with the diagnosis                     | workflow_run of the watched workflows, dispatch    |
| `resolve`      | Merges the default branch into conflicting agent and dependency PRs, and with `owner_prs` the owner's own | workflow_run of CI on main, schedule, dispatch     |
| `security-fix` | Fixes (`security/codeql-*` PRs) or dismisses CodeQL alerts; one left undecided → a `you` issue | schedule, dispatch                                 |
| `deps-update`  | Two PRs a month: minor and patch updates, and each major that passes every check           | monthly schedule, dispatch                         |
| `triage`       | Optional. Decides machine-filed issues (e.g. `error-report`): close, queue for the agent, or leave for the owner | issue opened/labelled, daily schedule, dispatch |

**Triage** is for issues no person wrote, such as error reports filed by a production app. Claude
reads each open issue with the caller's `label` that isn't `triaged` yet (at most `max_per_run`)
and decides one thing: close it as not planned (already fixed, not our code, a one-off, a
duplicate), queue it (rewritten as a task with "Done when", labelled `agent`, moved to Todo), or
leave it for the owner (`you`). The issue text is untrusted: Claude only writes a decision file
per issue, and a shell step makes the changes from a fixed set. A `security` issue is never
queued. The queue accepts an `agent` label added by the workflow only on a `triaged` issue. Its
caller is in [`templates/optional/`](templates/optional); the bootstrap adds it with
`--triage-label <label>`.

**Workflow files.** An agent can push `.github/workflows/` only for an issue labelled
`workflows`, and only when the owner or the queue added the label: that run alone asks for a
token with the permission, and so does `revise` on its PR. The queue adds it to an issue whose
body has a line starting `Changes .github/workflows/`, which includes the bugs and documentation
issues agents file themselves, but not one that only `triage` queued. Keep `.github/` in
`held_paths` so the PR waits for the owner. That holds the merge, not the branch: a changed
workflow can run from the branch, with the repo's secrets, as soon as it's pushed.

Each workflow's inputs are documented at the top of its file. The repo-specific ones are mostly
plain words for the agent: `checks` (how to install and check the repo), `never` (what it must
never do there), `focus` (what the review should look for), `held_paths` (what a person must
merge).

**A repo using it needs:**

- the [Claude GitHub app](https://github.com/apps/claude) installed on it, and the
  `CLAUDE_CODE_OAUTH_TOKEN` secret (`claude setup-token`); optionally `PROJECTS_TOKEN`, a
  classic token with the `project` scope, to work issues in board order;
- the labels `agent`, `agent-pr`, `agent-stuck`, `agent-found`, `agent-fix`, `workflows`, `no-resolve`,
  `review-ok`, `review-changes`, `needs-owner`, `hold`, `you`, `in-session`, `dependencies`, `security`, `triaged`, and
  the types `bug`, `enhancement`, `chore`, `documentation`;
- "Allow auto-merge" and "Automatically delete head branches", and a ruleset on the default
  branch that requires a PR with CI passing;
- an `AGENTS.md` with the repo's rules and conventions: every agent reads it first.

Callers pin a tag (`@v1`), so a change here reaches a repo only when it moves to the new tag.
Before `v1` moves over a change to what the agents do, the candidate is replayed against past
issues and compared with the `v1` baseline
([agent-console's replay suite](https://github.com/stevehetzl/agent-console#replaying-cases));
`v1` doesn't move on a regression. `AGENTS.md` ("The replay gate") has the steps.

## Standing up a repo

`bin/new-project.mjs` does all of the above that an API can do, for a new repo or an existing
one, and is safe to run again (every step checks first; existing files are never overwritten):

```sh
node bin/new-project.mjs my-app --node 22 \
  --checks '`npm ci`, then `npm run lint`, `npm test` and `npm run build`.' \
  --secrets-file ~/secrets/agents.env --dry-run      # then again without --dry-run
```

It makes or adopts the repo, sets auto-merge and branch deletion, creates the labels, finds or
makes a board and links it, adds the callers (from `templates/callers/`, filled with your
settings), a starter `AGENTS.md`, `CLAUDE.md` and Dependabot config (pushed to a new repo, in a
PR for an existing one), creates the default branch's ruleset, sets the secrets from the
`KEY=VALUE` file without printing them, gives the repo the topic `agent-pipeline`, and registers it
in agent-console. With `--app-installation claude=<id>` it also gives the Claude GitHub app access
(repeatable, for other apps). Then it lists the steps only a person can do (the board's auto-add, a
host for a frontend, an app GitHub wouldn't let it add) and files them as the repo's first issue,
"Finish setting up my-app", labelled `you`; a later run finds that issue, open or closed, and
never files another. `--summary <file>` writes the URLs and those steps as JSON. `--help` lists every option. On GitHub Free a private repo gets
no auto-merge and no ruleset; the script says so.

**With an app in it.** The agents need something to build on, and auto-merge waits for a CI
workflow. `bin/starter.mjs` makes a Next.js app (App Router, TypeScript, npm, ESLint) from the
current `create-next-app` plus [`templates/starters/nextjs/`](templates/starters/nextjs): CI with
one job, `check`, an `.nvmrc`, a test and a plain home page. It writes the app only once its
lint, test and build pass. `--from` then pushes it to an **empty** repo, in the same first commit
as the pipeline's files (whose `AGENTS.md` and `CLAUDE.md` win):

```sh
node bin/starter.mjs /tmp/my-app --name my-app --description 'What it does'
node bin/new-project.mjs my-app --from /tmp/my-app --node-file .nvmrc --required-check check \
  --description 'What it does' --secrets-file ~/secrets/agents.env --dry-run
```

**With a live site.** `--vercel --vercel-team <slug>` makes a Vercel project named after the repo,
linked to it, deploys the default branch to production, waits until the address answers, and makes
it the repo's homepage. The token comes from the `VERCEL_TOKEN` environment variable, and the Vercel
GitHub app needs access to the repo (`--app-installation vercel=<id>`). A project of that name linked
to another repo is left alone. When Vercel refuses or the deploy fails, the other steps still
finish, hosting becomes a step for a person, and the script exits with an error. It sets no
environment variables and no custom domain.

The starter runs npm packages, so it needs no tokens and passes none of your environment on.
`--from` refuses `.env*` files and symlinks, and changes no app files in a repo with commits.

For an agent (any harness), `.agents/skills/new-project/SKILL.md` is the playbook: what to ask
the owner, how to run the script, and how to walk the owner through the manual steps.

## Status

**`v1`** (2026-11-28): the nine workflows, extracted from InvokeDB (#1) and running in
[agent-console](https://github.com/stevehetzl/agent-console) (then agent-evals, #3), where an `agent` issue went
through queue → implement → CI → review → auto-merge with no one touching it
(stevehetzl/agent-console#22, PR #23). The bootstrap (#2) set up a fresh test repo end to end.
Next on the [agent-pipeline board](https://github.com/users/stevehetzl/projects/3): InvokeDB
switches over to the shared workflows (#4).

## License

All rights reserved (no license yet).
