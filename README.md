# agent-pipeline

Reusable GitHub Actions workflows and a bootstrap that set up a repo whose issues are worked by
Claude agents, end to end: a queue that takes issues in board order, an agent that implements
each one and opens a PR, a Claude review, revisions after it, repairs of failed CI, merge
conflicts resolved, auto-merge, CodeQL fixes and monthly dependency updates.

It comes out of [InvokeDB](https://github.com/stevehetzl/invokedb), where these workflows were
built and run first, and every repo using it is measured by
[agent-evals](https://github.com/stevehetzl/agent-evals) (runs, cost, time to signal), live at
**https://agent-evals-app.vercel.app**.

## Status

Being extracted from InvokeDB. The plan is on the
[agent-pipeline board](https://github.com/users/stevehetzl/projects/3):

1. Move InvokeDB's generic workflows here as reusable workflows (`on: workflow_call`), with each
   repo's specifics (check commands, held paths, board number, deploy workflow) as inputs.
2. A bootstrap script, run through a Claude Code skill: repo, labels, board, ruleset, secrets,
   caller workflows, starter `AGENTS.md`, and the repo registered in agent-evals; then the steps
   only a person can do (installing the Claude GitHub app, the board's auto-add, Vercel).
3. agent-evals adopts it first; InvokeDB switches over last.

## License

All rights reserved (no license yet).
