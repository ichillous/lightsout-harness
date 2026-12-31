// lightsout-harness: saved queries for Neo4j Browser.
// Open Neo4j Browser (node .lightsout/bin/lightsout.mjs graph status prints the address), sign in as user neo4j
// with the password in .lightsout/secrets/neo4j.json, then paste any query below and press Run.
// To keep them: star a query in the editor and it is saved under Favorites.
// The same views are in the dashboard: node .lightsout/bin/lightsout.mjs dashboard
// (Run these from the repo root. No .lightsout/bin/ yet? Use npx -y github:ichillous/lightsout-harness instead.)

// name: Architecture map (modules and how they depend on each other)
MATCH (a:Module)-[d:DEPENDS_ON]->(b:Module)
RETURN a, d, b
ORDER BY d.weight DESC
LIMIT 300;

// name: Biggest modules
MATCH (m:Module)<-[:IN_MODULE]-(f:File)
RETURN m.path AS module, count(f) AS files, sum(CASE WHEN f.test THEN 1 ELSE 0 END) AS tests
ORDER BY files DESC
LIMIT 25;

// name: Hot spots: files that change most
MATCH (f:File) WHERE f.churn > 0
RETURN f.path AS file, f.churn AS changes, f.fanIn AS importers
ORDER BY changes DESC
LIMIT 25;

// name: Hot spots: files most depended on
MATCH (f:File) WHERE f.fanIn > 0
RETURN f.path AS file, f.fanIn AS importers, f.churn AS changes
ORDER BY importers DESC
LIMIT 25;

// name: Blast radius of one file (change the path)
MATCH (target:File {path: 'src/order.js'})
MATCH p = (caller:File)-[:IMPORTS*1..3]->(target)
RETURN p
LIMIT 100;

// name: Who calls a symbol (change the name)
MATCH (caller:File)-[:CALLS]->(s:Symbol {lname: toLower('placeOrder')})<-[:DEFINES]-(home:File)
RETURN caller.path AS caller, s.name AS symbol, home.path AS definedIn
LIMIT 50;

// name: Tests that cover a file (change the path)
MATCH (t:File)-[:COVERS]->(f:File {path: 'src/order.js'})
RETURN t.path AS test;

// name: Test coverage by module
MATCH (f:File) WHERE NOT f.test
OPTIONAL MATCH (t:File)-[:COVERS]->(f)
WITH f.module AS module, f, count(t) > 0 AS covered
RETURN module, count(f) AS files, sum(CASE WHEN covered THEN 1 ELSE 0 END) AS coveredFiles,
       round(100.0 * sum(CASE WHEN covered THEN 1 ELSE 0 END) / count(f)) AS percent
ORDER BY files DESC
LIMIT 50;

// name: Untested files that matter most
MATCH (f:File) WHERE NOT f.test AND NOT ()-[:COVERS]->(f)
RETURN f.path AS file, coalesce(f.churn, 0) AS changes, coalesce(f.fanIn, 0) AS importers
ORDER BY changes + importers DESC
LIMIT 25;

// name: Import cycles between modules
MATCH (a:Module)-[:DEPENDS_ON]->(b:Module)-[:DEPENDS_ON]->(a)
WHERE a.path < b.path
RETURN a.path AS module, b.path AS other;

// name: Recent commits and the files they touched
MATCH (c:Commit)-[:TOUCHES]->(f:File)
RETURN c.short AS commit, c.date AS date, c.subject AS subject, collect(f.path)[0..10] AS files
ORDER BY date DESC
LIMIT 20;

// name: Lessons learned and the files they apply to
MATCH (l:Lesson), (f:File)
WHERE any(tag IN l.tags WHERE f.path STARTS WITH tag)
RETURN l.id AS lesson, l.rule AS rule, collect(f.path)[0..10] AS files
LIMIT 50;

// name: Last sync
MATCH (m:LightsoutMeta {key: 'sync'})
RETURN m.at AS syncedAt, m.head AS commit, m.files AS files, m.partial AS partial;
