# Privacy

lightsout-harness runs entirely on your own computer.

- **No data collection.** The plugin and the command-line tool (`node .lightsout/bin/lightsout.mjs`, or `npx -y github:ichillous/lightsout-harness` before a repo is set up) collect no analytics, telemetry or personal data, and send nothing to the author.
- **What stays on your computer:** the code graph, lessons, run reports, backups and dashboard data live in `.lightsout/` inside your repo. Neo4j, when used, runs locally on `127.0.0.1`. The Neo4j password is stored only in `.lightsout/secrets/neo4j.json` and is never printed or logged.
- **What leaves your computer, and only when you ask for it:**
  - Claude Code itself talks to Anthropic, under your own Claude account and Anthropic's terms. The harness doesn't change that.
  - When Claude ships your work, it uses your own GitHub or Bitbucket sign-in to push a branch and open a pull request on that host.
  - Setup may download free tools (Node.js, Git, Claude Code, GitHub CLI, Neo4j, optional Graphify) from their official sources.
- **Secrets.** The guard hook blocks Claude from reading `.env` files, keys and certificates. During `build` and `run`, secret-looking environment variables are removed before Claude Code starts, and check output is redacted.
- **Children.** The tool is not directed at people under 18.

Questions: open an issue at https://github.com/ichillous/lightsout-harness/issues
