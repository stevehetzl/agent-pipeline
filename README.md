# agent-pipeline

Reusable GitHub Actions workflows and a bootstrap that set up a repo whose issues are worked by
Claude agents, end to end: a queue that takes issues in board order, an agent that implements
each one and opens a PR, a Claude review, revisions after it, repairs of failed CI, merge
conflicts resolved, auto-merge, CodeQL fixes and monthly dependency updates.

It comes out of [InvokeDB](https://github.com/stevehetzl/invokedb), where these workflows were
built and run first, and every repo using it is measured by
[agent-evals](https://github.com/stevehetzl/agent-evals) (runs, cost, time to signal), live at
**https://agent-evals-app.vercel.app**.

## The workflows

Each is a reusable workflow in `.github/workflows/` (`on: workflow_call`). A repo keeps a short
caller per workflow in its own `.github/workflows/`, with the triggers, permissions,
concurrency and its settings (`with:`); copy them from [`examples/callers/`](examples/callers).

| Workflow       | What it does                                                                               | Caller runs on                                     |
| -------------- | ------------------------------------------------------------------------------------------ | -------------------------------------------------- |
| `agent-queue`  | Starts `implement` on the next `agent` issue, in board order, one at a time                | issue labelled, agent PR closed/labelled, schedule |
| `implement`    | The agent works one issue: branch, change, checks, PR labelled `agent-pr`                  | dispatch (`issue`), from the queue                 |
| `review`       | Claude reviews each PR (inline comments, the issue's "Done when"), labels the verdict      | pull_request                                       |
| `automerge`    | Merges a PR when CI passed and the review said `review-ok`; parks held paths `needs-owner` | workflow_run of CI and Review, push, dispatch      |
| `revise`       | Fixes or answers each finding of a `review-changes` review (at most 2 rounds)              | workflow_run of Review and CI, dispatch (`pr`)     |
| `repair`       | Fixes a failed CI/deploy/E2E run, or opens an issue with the diagnosis                     | workflow_run of the watched workflows, dispatch    |
| `resolve`      | Merges the default branch into conflicting agent and dependency PRs                        | workflow_run of CI on main, schedule, dispatch     |
| `security-fix` | Fixes or dismisses CodeQL alerts in `security/codeql-*` PRs                                | schedule, dispatch                                 |
| `deps-update`  | Two PRs a month: minor and patch updates, and each major that passes every check           | monthly schedule, dispatch                         |

Each workflow's inputs are documented at the top of its file. The repo-specific ones are mostly
plain words for the agent: `checks` (how to install and check the repo), `never` (what it must
never do there), `focus` (what the review should look for), `held_paths` (what a person must
merge).

**A repo using it needs:**

- the [Claude GitHub app](https://github.com/apps/claude) installed on it, and the
  `CLAUDE_CODE_OAUTH_TOKEN` secret (`claude setup-token`); optionally `PROJECTS_TOKEN`, a
  classic token with the `project` scope, to work issues in board order;
- the labels `agent`, `agent-pr`, `agent-stuck`, `agent-found`, `agent-fix`, `review-ok`,
  `review-changes`, `needs-owner`, `hold`, `you`, `dependencies`, `security`, and the types
  `bug`, `enhancement`, `chore`, `documentation`;
- "Allow auto-merge" and "Automatically delete head branches", and a ruleset on the default
  branch that requires a PR with CI passing;
- an `AGENTS.md` with the repo's rules and conventions: every agent reads it first.

Callers pin a tag (`@v1`), so a change here reaches a repo only when it moves to the new tag.

## Status

**`v1`** (2026-11-28): the nine workflows, extracted from InvokeDB (#1) and running in
[agent-evals](https://github.com/stevehetzl/agent-evals) (#3), where an `agent` issue went
through queue → implement → CI → review → auto-merge with no one touching it
(stevehetzl/agent-evals#22, PR #23). The plan is on the
[agent-pipeline board](https://github.com/users/stevehetzl/projects/3); next:

- A bootstrap script and an agent-agnostic playbook (#2): repo, labels, board, ruleset, secrets,
  callers, starter `AGENTS.md`, and the repo registered in agent-evals; then the steps only a
  person can do (the Claude GitHub app, the board's auto-add, Vercel).
- InvokeDB switches over to the shared workflows (#4).

## License

All rights reserved (no license yet).
