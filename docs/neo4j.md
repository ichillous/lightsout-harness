# Code graph in Neo4j: facts, choices and limits

This page is for people who maintain the harness. Every fact below was looked up on 2026-12-23
from the source linked next to it. Where a fact could not be checked, it says so.

## What the harness does

- `setup` installs Neo4j as part of the default setup (not only `--full`), then `graph up` starts one
  Neo4j per repo on local ports (picked from the repo's path hash, 20000-23999), bound to 127.0.0.1.
- The password is 32 random URL-safe characters (`crypto.randomBytes(24)`), stored only in
  `.lightsout/secrets/neo4j.json`: mode 0600 where the OS supports it, a `*` `.gitignore` inside the
  folder plus a `.lightsout/secrets/` line in the repo's `.gitignore`, a `Read(./.lightsout/secrets/**)`
  deny rule, and the guard hook blocks any tool call that names the folder. It is never printed or logged.
- Claude reads Neo4j through the HTTP Query API with Node's built-in `fetch` (no driver, no dependency).
  Hooks give Neo4j a strict time budget (0.8 s for the context hook) and fall back to `.lightsout/graph.json`
  on any error, and mark Neo4j down for 30 seconds so later prompts don't wait on it.
- Sync is incremental (a per-file signature of content hash, resolved imports, calls and covers), batched
  with `UNWIND ... MERGE`, saved after every batch, capped in time, and resumed on the next sync.

## Facts checked, with sources

| Fact | Source |
| --- | --- |
| The Query API is `POST /db/<database>/query/v2` with a JSON body `{"statement", "parameters"}`, Basic auth on every request; the answer has `data.fields` and `data.values` (one array per row) and `bookmarks`. It answers 202 even when a statement fails, so errors must be read from the body; 401 means bad credentials. | https://neo4j.com/docs/query-api/current/query/ |
| Errors come back as an `errors` array whose items have `code` and `message`. Explicit transactions live under `/query/v2/tx` and expire after 60 s idle (`server.queryapi.transaction_idle_timeout`). | https://neo4j.com/docs/query-api/current/transactions/ |
| The Query API was introduced in 5.19 and is enabled by default since 5.25 (before that, add `QUERY_API_ENDPOINTS` to `server.http_enabled_modules`). Self-managed servers serve it on 7474 (HTTP) and 7473 (HTTPS). | https://neo4j.com/docs/query-api/current/ |
| Bolt (7687) is meant for the official drivers; the Query API needs none. | https://neo4j.com/docs/query-api/current/endpoints/ |
| Docker: image `neo4j`; Community has no suffix, Enterprise has `-enterprise` and needs `NEO4J_ACCEPT_LICENSE_AGREEMENT=yes`. `NEO4J_AUTH=neo4j/<password>` sets the password (user name fixed as `neo4j`); minimum length 8; it has no effect when `/data` already holds a database. Mount `/data` to keep data. The manual current on that day was 2026.11. | https://neo4j.com/docs/operations-manual/current/docker/introduction/ |
| Docker tags include `2026-community` (newest 2026.x Community, 2026.11.0 that day), `5-community` (5.26 LTS) and `community`. The harness pins `neo4j:2026-community` (config key `graph.neo4j.image`). | https://hub.docker.com/_/neo4j?tab=tags and https://hub.docker.com/v2/repositories/library/neo4j/tags/?page_size=100&name=2026 |
| Settings become Docker env vars with `NEO4J_` in front, `.` as `_` and `_` as `__`: `NEO4J_server_memory_heap_initial__size`, `NEO4J_server_memory_heap_max__size`, `NEO4J_server_memory_pagecache_size`. | https://neo4j.com/docs/operations-manual/current/docker/ref-settings/ and https://neo4j.com/docs/operations-manual/current/docker/configuration/ |
| Memory: set `server.memory.heap.initial_size` and `server.memory.heap.max_size` to the same value; size `server.memory.pagecache.size` to the data plus indexes plus about 20%; `neo4j-admin server memory-recommendation` gives a starting point. | https://neo4j.com/docs/operations-manual/current/performance/memory-configuration/ |
| Debian/Ubuntu: key `https://debian.neo4j.com/neotechnology.gpg.key` dearmored to `/etc/apt/keyrings/neotechnology.gpg`, source `deb [signed-by=/etc/apt/keyrings/neotechnology.gpg] https://debian.neo4j.com stable latest`, package `neo4j` (Community). Neo4j 2025.x and later need Java 21 (Java 25 also from 2025.10); apt installs it. Version-pinned repo lines exist to avoid accidental upgrades. | https://www.neo4j.com/docs/operations-manual/current/installation/linux/debian/ and https://debian.neo4j.com/ |
| Red Hat family: `rpm --import https://debian.neo4j.com/neotechnology.gpg.key`, `/etc/yum.repos.d/neo4j.repo` with `baseurl=https://yum.neo4j.com/stable/latest`, package `neo4j`. | https://www.neo4j.com/docs/operations-manual/current/installation/linux/rpm/ |
| Homebrew: formula `neo4j` (2026.10.1 that day), depends on `openjdk@21` and `cypher-shell`, license GPL-3.0-or-later. | https://formulae.brew.sh/api/formula/neo4j.json |
| Windows: Java 21 (Oracle or Zulu JDK 21; Java 25 from 2025.10), the "Windows Executable" zip from the Neo4j Deployment Center, `bin\neo4j console`; a Windows service needs a dedicated user. | https://www.neo4j.com/docs/operations-manual/current/installation/windows |
| Initial password: `neo4j-admin dbms set-initial-password <password>`, once, before the first start. Without it the password is `neo4j` and must be changed at first login. | https://neo4j.com/docs/operations-manual/current/configuration/set-initial-password/ |
| Community Edition is licensed GPL v3. | https://neo4j.com/licensing/ |
| NeoDash 2.x is Apache 2.0, but the open-source version is marked legacy and unsupported; the supported "NeoDash commercial" is for Enterprise Edition. | https://neo4j-contrib.github.io/neodash/neodash/2.4/user-guide/faq/ |
| winget has `Microsoft.OpenJDK.21` (Microsoft Build of OpenJDK 21). | https://winstall.app/apps/Microsoft.OpenJDK.21 |

## Choices that follow from those facts

- **HTTP Query API, not Bolt.** Bolt needs a driver (an npm dependency); the Query API needs only `fetch`.
  It is on by default from 5.25, and the image the harness pins is 2026.x.
- **Docker first.** It is the same on every OS, needs no Java, and keeps Neo4j away from the system. The
  container binds `127.0.0.1:<port>` only and keeps data in a named volume per repo. The password reaches
  the container through a one-use `--env-file` in the secrets folder that is deleted right after
  `docker run`, never on the command line. (Anyone who can run `docker inspect` on the machine can still
  read container env vars; that is the same user, or root.)
- **Native install second.** Each repo still gets its own data folder (`~/.lightsout/neo4j/<repo>/`) and
  ports, through its own `neo4j.conf` (`NEO4J_CONF`). `neo4j-admin dbms set-initial-password` takes the
  password as an argument, once, before the first start; it is briefly visible in the process list of
  this machine.
- **Our own dashboard, not NeoDash.** The open-source NeoDash is unsupported, and the supported one is
  for Enterprise. The harness serves its own zero-dependency page instead, and ships saved queries for
  Neo4j Browser (`node .lightsout/bin/lightsout.mjs graph queries`).
- **Uniqueness constraints on single properties** (`File.path`, `Symbol.id`, `Module.path`, `Commit.sha`,
  `Lesson.id`), plus indexes on `Symbol.lname`, `File.module`, `File.test`, `File.churn`. Node key and
  composite key constraints were avoided.

## The model in Neo4j

```
(:File {path, lang, hash, test, module, dir, name, symbolCount, churn, fanIn})
(:Symbol {id: "<path>#<name>", name, lname, file})   (:Module {path})
(:Commit {sha, short, date, subject})                 (:Lesson {id, date, tags, rule, broke, fix, status})
(File)-[:DEFINES]->(Symbol)    (File)-[:IMPORTS]->(File)    (File)-[:CALLS]->(Symbol)
(test File)-[:COVERS]->(File)  (File)-[:IN_MODULE]->(Module) (Module)-[:DEPENDS_ON {weight}]->(Module)
(Commit)-[:TOUCHES]->(File)    (:LightsoutMeta {key: 'sync', at, head, files, partial})
```

## Honest limits

- **Community Edition is single-node.** No clustering, no online backup, one user database (`neo4j`).
  That is why each repo gets its own instance.
- **GPL v3 applies to Neo4j itself, not to the harness.** The harness installs Neo4j from Neo4j's own
  channels and talks to it over HTTP; it does not ship or link Neo4j code, and stays MIT. Whoever
  redistributes Neo4j is bound by the GPL. Enterprise Edition has a commercial license and is not used.
- **Windows without Docker needs Java 21.** `setup` installs Microsoft's OpenJDK 21 with winget when
  winget is there. The zip download address follows the pattern
  `https://dist.neo4j.org/neo4j-community-<version>-windows.zip` (version in `graph.neo4j.windowsZipVersion`);
  that exact address was **not verified** (the docs only name the Deployment Center). If it fails, `setup`
  says so and the Deployment Center or Docker Desktop are the way through.
- **Linux without Docker** needs `sudo` for apt or yum. Without a usable `sudo`, `setup` prints the one line
  for the person to type. Other package managers get a link.
- **Not run against a real Neo4j in this repo's tests.** Tests use a fake Query API server; the Cypher was
  written against the Neo4j 5/2026 syntax but needs a first real run to confirm (see the PR notes).
- **The graph is best effort.** Pattern matching, not a compiler: dynamic imports, reflection, DI
  containers and generated code are missed; `CALLS` means "this file names a symbol from a file it imports".
- **The `apt`/`yum` repos use the `latest` channel**, so a later `apt upgrade` can move to a newer Neo4j.
  The graph is derived from the code, so `graph rebuild` recovers from any store-format change.

## Grounding: the graph is for Claude first

The graph exists so Claude builds against the real code instead of guessing. Two hooks use it on every edit.

- **Before an edit (`ground.mjs`, PreToolUse on Edit, Write and MultiEdit).** Claude gets the map of the file it
  is about to change: what it defines, which files use it and which of its names they use, what it imports,
  and the tests that cover it. A new file gets the files already in its folder and their names. The same hook
  checks the proposed text and warns before anything is written. It never blocks or allows; it only adds
  context (`hookSpecificOutput.additionalContext`, which Claude Code shows next to the tool result:
  https://code.claude.com/docs/en/hooks). Neo4j gets a 250 ms budget (`grounding.budgetMs`), then
  `.lightsout/graph.json` is used, but only when it is under 10 MB (`grounding.maxGraphJsonBytes`); a bigger
  graph.json is too slow to read on every edit, so big repos need Neo4j for the map.
- **After an edit (`verify-edit.mjs`, PostToolUse).** It reads the file as written and flags: imports of files that
  don't exist, packages that are not in package.json, a lockfile, node_modules or the standard library, named
  imports the target file doesn't define, and calls of plain names that nothing in the file defines or imports
  and that are no global. JavaScript and TypeScript get all four; Python gets the import checks; other
  languages are not checked yet. Only what the edit added is flagged, so old code is not blamed. Flags go back
  to Claude at once (`decision: "block"` with the list) and stay open in `.lightsout/state/flags/` until the
  code is fixed. The done gate, and each round of `run`, re-check them from disk and fail as a check named
  "grounding check" while any is open. A deliberate exception is written in the file:
  `// lightsout-allow: <name> <why>`, where reviewers see it. Errors in the checker count as no flags.

### Measured (2026-12-23, this machine: 4-core Xeon 2.3 GHz, Node 22.24, Linux)

`node .lightsout/bin/lightsout.mjs graph bench` times the lookup on the current repo. Numbers below were taken with a
**fake Neo4j server** (the test fixture, answering from canned rows in a few ms) and with graph.json. They show
the harness's own overhead, not a real Neo4j's query time, which is **not measured yet**.

| Repo | graph.json size | graph.json: parse + lookup per edit | Neo4j (fake) lookup p50 / p95 | Whole hook p50 (new Node process), map from |
| --- | --- | --- | --- | --- |
| this repo, 82 files | 0.1 MB | 0.5 ms | 1.7 / 4.5 ms | 49 ms, graph.json |
| synthetic, 5,000 files | 2.8 MB | 32 ms | 1.9 / 5.4 ms | 93 ms (graph.json) / 133 ms (fake Neo4j) |
| synthetic, 20,000 files | 11.6 MB | 154 ms | 2.5 / 8.1 ms | 131 ms, fake Neo4j (graph.json is over the 10 MB cap, so no map without Neo4j) |
| synthetic, 100,000 files | 59 MB | 701 ms | 1.8 / 6.0 ms | 132 ms, fake Neo4j (no map without Neo4j) |

The Neo4j path costs about 85 ms more per hook than an idle one, almost all of it Node starting `fetch` in a
fresh process. The synthetic repos are generated graph.json files (10 symbols and 5 imports per file).

Checker, on its fixture and on real code:

- `test/fixtures/hallucinations.mjs`: 13 made-up references planted in a JS and a Python file (missing files,
  packages, exports, calls). **Caught 13 of 13; 0 false flags** on the real imports and calls mixed in with them.
- This repo's own 75 JS files: **0 flags** (the code runs and its tests pass, so any flag would be false).
- 621 files from 7 npm packages installed on this machine (npm, eslint, nodemon, http-server, playwright,
  @npmcli/arborist, pacote): **1 flag**, and it is real: playwright's bundle calls `serveHtmlReportWithHMR`,
  which is defined nowhere, in a branch behind `false ?` that never runs.

**Not measured yet:** how often Claude makes things up in real sessions, with and without grounding; real
Neo4j query times on a real 100k-file repo; Python precision on real projects. Treat the numbers above as
overhead and checker accuracy on known cases, not as a hallucination rate.
