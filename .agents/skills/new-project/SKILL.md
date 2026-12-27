---
name: new-project
description: Stand up a new repo (or bring an existing one up to date) for the agent pipeline: the repo, labels, board, caller workflows, AGENTS.md, ruleset, secrets and agent-console, then walk the owner through the steps only a person can do.
---

# Stand up a repo for the agent pipeline

A playbook for any coding agent (Claude Code, Codex, Cursor...) or a person. The work is done by
`bin/new-project.mjs` in this repo; this file says how to drive it. Nothing here depends on a
particular agent or tool.

## 1. Ask the owner, one question at a time

Only what the script can't guess:

1. **The repo's name** (and a one-line description if it's new). New repos are public unless the
   owner says private. A private repo on GitHub Free gets no auto-merge and no ruleset; say so.
2. **The stack and the checks:** the exact commands that install and check it (e.g. "`npm ci`,
   then `npm run lint`, `npm test` and `npm run build`"). Look at the repo first if it exists
   (`package.json` scripts, its CI workflow) and propose them.
3. **The Node version**, if it's a Node repo (`.nvmrc`, or `engines` in `package.json`).
4. **Anything the agents must never do there** (e.g. "never run the deploy script") and **what the
   review should look for** (a sentence or two each; both may be empty).
5. **Paths a person must merge** (default `.github/`; add deploy config, migrations...).
6. **The CI job names** the default branch should require, if the repo has CI already.

## 2. Dry run, then run

From this repo's root:

```sh
node bin/new-project.mjs <name> --node 22 --checks "<the commands>" \
  [--never "<text>"] [--focus "<text>"] [--held ".github/ deploy/"] \
  [--required-check <job>] [--secrets-file ~/path/to/secrets.env] --dry-run
```

Show the owner the dry run's plan. Then run it without `--dry-run`. It's safe to run again: every
step checks first and never overwrites an existing file.

- **A new Next.js app:** make it first, then add `--from` to the command above. Only an empty repo
  gets the app; one with commits keeps its files.

  ```sh
  node bin/starter.mjs <new folder> --name <name> --description "<one line>"
  node bin/new-project.mjs <name> --from <that folder> --node-file .nvmrc --required-check check …
  ```
- `--secrets-file` is a `KEY=VALUE` file holding `CLAUDE_CODE_OAUTH_TOKEN` (and optionally
  `PROJECTS_TOKEN`) that the owner keeps out of every repo. The script hands the values to
  `gh secret set` without printing them. Never read, print or copy the values yourself.
- `--app-installation claude=<id>` gives the Claude GitHub app access to the repo (repeatable, e.g.
  `vercel=<id>`). The id is the number in the address of the app's Configure page under
  https://github.com/settings/installations. If GitHub refuses, it stays a manual step.
- `--vercel --vercel-team <slug>` makes the Vercel project and its first production deployment. The
  owner puts the token in `VERCEL_TOKEN` themselves; never read or print it. The Vercel app needs
  access as well (`--app-installation vercel=<id>`). If it fails, the script says why, leaves the
  step to a person and exits with an error; run it again once that's fixed.
- `--summary <file>` writes the repo, board, first issue and production URLs and the manual steps as JSON.
- An existing repo gets a PR with the missing files ("Set up the agent pipeline"), not a push.

## 3. Walk the owner through the manual steps

The script ends with a numbered list of steps it couldn't do, also filed as the repo's first issue
("Finish setting up <name>", labelled `you`; tick them there): the Claude GitHub app's access
(without `--app-installation`), the board's auto-add, the token if it wasn't in a secrets file, a host for a frontend.
Give the owner **one step at a time**, with the exact link and clicks, and wait for each.

If you can drive a browser and the owner asks you to, you may do the clicks yourself: the
Claude app's repository list (Settings → Applications → Claude → Configure → add the repo →
Save) and the board's workflow (Workflows → Auto-add to project → Edit → filter
`is:issue is:open` → Save and turn on). Never enter a password or a token in a browser.

## 4. Check it works

1. Run the script again with `--dry-run`: it should say `=` for every step it can do.
2. Fill in the `AGENTS.md` sections marked _TODO_ with the owner (what it is, commands, rules):
   every agent reads it first.
3. Open a small, well-scoped issue with a "**Done when**" list, have the owner label it `agent`,
   and watch: the queue starts implement, the PR gets CI and the review, and auto-merge merges
   it. `gh run list -R <owner>/<name>` shows each step.
