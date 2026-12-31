# Submitting to Claude's plugin directory

The owner needs a paid claude.ai plan, GitHub connected on claude.ai, and push access to this repo.

1. Open https://claude.ai/directory/manage, select **Submit new**, then **Plugin bundle**.
2. **Source:** repository `ichillous/lightsout-harness`, plugin path empty (the plugin is at the repo root), branch `main`. Select **Validate**.
3. **Listing details** come from `.claude-plugin/plugin.json` and `README.md`. Change them in the repo, not in the form.
4. **Data handling:** use the answers below.
5. **Compliance:** the contact email and the four acknowledgements are the owner's to accept.
6. **Review and submit:** keep **GitHub push webhook**, leave **Auto-publish passing versions** off for the first version, and select **Submit for review**.

## Data handling answers

- **Does it read or store personal data?** No. It reads the code in the repo you open, on your computer, and writes its own state to `.lightsout/` in that repo. It collects nothing about you.
- **Does it send data to services other than its declared connectors?** It has no connectors, and it sends nothing to its author. It talks to Neo4j on your own computer. It reaches GitHub or Bitbucket with your own sign-in only when you ask Claude to ship. `build` and `run` talk to Claude (`api.anthropic.com`) with your own Claude sign-in, and the apps they build install their own packages from those packages' usual registries (for example `registry.npmjs.org`). When no copy of the harness is on the computer, the repo launcher downloads it from GitHub (`github.com`, `codeload.github.com`). Setup downloads only missing tools: Git, Claude Code, the GitHub CLI, Neo4j, and with `--full` uv and Graphify, from their official sources or your package manager. Every host is in `network.hosts` and in the README section "What the plugin runs and connects to".
- **How long does it keep data?** It keeps nothing outside your repo. The files in `.lightsout/` stay until you delete them or run `node .lightsout/bin/lightsout.mjs restore`.
- **Is it intended for people under 18?** No.

## What a reviewer may look at

- Shipping uses your own `GH_TOKEN` or `BITBUCKET_TOKEN` when set, and sends it only to that host.

`claude plugin validate . --profile directory --strict` passes.
