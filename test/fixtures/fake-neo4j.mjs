// A stand-in for Neo4j's HTTP Query API (POST /db/<db>/query/v2), so the client, the sync and the
// hooks can be tested without a real database. It checks Basic auth, records every statement with its
// parameters, and answers from simple rules.
import http from 'node:http';

export async function fakeNeo4j({ user = 'neo4j', password = 'test-password-123', delayMs = 0, rules = [] } = {}) {
  const calls = [];
  // `password` may be a function, read on every request (for passwords the code under test generates).
  const authFor = () => `Basic ${Buffer.from(`${user}:${typeof password === 'function' ? password() : password}`).toString('base64')}`;
  const answer = (statement, parameters) => {
    for (const r of rules) {
      const out = r(statement, parameters);
      if (out) return out;
    }
    if (/RETURN 1 AS ok/.test(statement)) return { fields: ['ok'], values: [[1]] };
    if (/RETURN count\(\*\) AS deleted/.test(statement)) return { fields: ["deleted"], values: [[0]] };
    return { fields: [], values: [] };
  };
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => (body += d));
    req.on('end', async () => {
      if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
      if (req.method === 'GET' && req.url === '/') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ neo4j_version: '2026.11.0', neo4j_edition: 'community' }));
      }
      if (req.headers.authorization !== authFor()) {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ errors: [{ code: 'Neo.ClientError.Security.Unauthorized', message: 'Invalid credential.' }] }));
      }
      const m = req.url.match(/^\/db\/([^/]+)\/query\/v2$/);
      if (req.method !== 'POST' || !m) {
        res.writeHead(404);
        return res.end();
      }
      let json;
      try {
        json = JSON.parse(body);
      } catch {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ errors: [{ code: 'Neo.ClientError.Request.InvalidFormat', message: 'bad json' }] }));
      }
      calls.push({ db: m[1], statement: json.statement, parameters: json.parameters || {} });
      const out = answer(json.statement, json.parameters || {});
      res.writeHead(202, { 'Content-Type': 'application/json' });
      if (out.error) return res.end(JSON.stringify({ errors: [out.error] }));
      res.end(JSON.stringify({ data: { fields: out.fields, values: out.values }, bookmarks: ['FB:fake'] }));
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  return {
    url: `http://127.0.0.1:${port}`,
    port,
    user,
    password,
    calls,
    clear: () => calls.splice(0, calls.length),
    close: () => new Promise((r) => server.close(r))
  };
}
