---
name: lightsout-ship
description: Ships finished, green work from a lightsout/* branch to GitHub or Bitbucket (Cloud or Server/Data Center) according to the ship mode in .lightsout/config.json - branch, pr, pr-automerge or none. Use after all checks pass and the reviewer has no blockers.
---

# Ship

Read `ship`, `baseBranch` and `host` from `.lightsout/config.json`. Make sure every check passed on the latest commit before you ship.

| ship mode | what you do |
| --- | --- |
| `none` | Commit on the lightsout branch. Do not push. |
| `branch` | Push the lightsout branch. |
| `pr` | Push and open a pull request to the base branch. Leave it open. |
| `pr-automerge` (default) | Push, open a pull request, and turn on the platform's auto-merge so it merges when the remote CI passes. Branch protection still applies. Review is optional. |

Push with `git push -u origin HEAD`. Never force-push to the base branch. Never print a token.

## Pull request text
Title: `<type>(<scope>): <what>`. Body, short:
- **Before:** what a user saw.
- **After:** what they see now.
- **How:** one paragraph.
- **Checks:** each check and its result.
- A last line: `Built by lightsout-harness`.

## GitHub (host `github`)
Use the `gh` CLI if it is signed in (`gh auth status`), otherwise the REST API with `$GH_TOKEN` or `$GITHUB_TOKEN`.
- Open: `gh pr create --base <base> --head <branch> --title "..." --body-file <file>`
- Auto-merge: `gh pr merge --auto --squash <number>`. If the repository does not allow auto-merge, leave the pull request open and say so in the run log.

## Bitbucket Cloud (host `bitbucket-cloud`, bitbucket.org)
REST API 2.0 at `https://api.bitbucket.org/2.0/repositories/<workspace>/<repo>`. Authenticate with `$BITBUCKET_TOKEN` (an access token, as `Authorization: Bearer`) or `$BITBUCKET_USER` plus `$BITBUCKET_TOKEN` (an app password, as basic auth). Never echo either value.
- Open: `POST /pullrequests` with `{"title": "...", "description": "...", "source": {"branch": {"name": "<branch>"}}, "destination": {"branch": {"name": "<base>"}}, "close_source_branch": true}`.
- Auto-merge: Bitbucket Cloud has no merge-when-green switch on every plan. Poll `GET /commit/<sha>/statuses` every 60 seconds until all builds are `SUCCESSFUL` (stop at the run's time cap), then `POST /pullrequests/<id>/merge` with `{"merge_strategy": "squash"}`. If a build fails, fix it like any failed check.

## Bitbucket Server / Data Center (host `bitbucket-server`)
REST API 1.0 at `<server>/rest/api/1.0/projects/<KEY>/repos/<slug>`, with `Authorization: Bearer $BITBUCKET_TOKEN` (an HTTP access token).
- Open: `POST /pull-requests` with `{"title": "...", "description": "...", "fromRef": {"id": "refs/heads/<branch>"}, "toRef": {"id": "refs/heads/<base>"}}`.
- Auto-merge: check `GET /pull-requests/<id>/merge`; when `canMerge` is true and builds are green, `POST /pull-requests/<id>/merge?version=<version>`.

## Other hosts
Push the branch and write the compare link to the run log.
