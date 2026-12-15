'use strict';
// Shared test helpers: a static server for site/ and a fake Supabase Auth/REST API.
const http = require('http');
const fs = require('fs');
const path = require('path');

const SITE = path.join(__dirname, '..', 'site');
const SUPA = 'https://lqugnykkxpnsjvcyzfdx.supabase.co';
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png' };

function startServer() {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    let file = path.join(SITE, decodeURIComponent(url.pathname));
    if (!file.startsWith(SITE)) { res.writeHead(403); return res.end(); }
    if (file.endsWith(path.sep)) file = path.join(file, 'index.html');
    fs.readFile(file, (err, buf) => {
      if (err) { res.writeHead(404); return res.end('not found'); }
      res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream' });
      res.end(buf);
    });
  });
  return new Promise(ok => server.listen(0, '127.0.0.1', () => ok({ server, base: `http://127.0.0.1:${server.address().port}/` })));
}

// Fake Supabase. users: email -> { password, confirmed, username, id }
function fakeSupabase(opts = {}) {
  const state = {
    confirmEmails: opts.confirmEmails ?? false,
    users: new Map(Object.entries(opts.users || {})),
    calls: [],
    offline: false,
  };
  const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': '*', 'Access-Control-Expose-Headers': '*' };
  const json = (route, status, body) => route.fulfill({ status, headers: { ...cors, 'Content-Type': 'application/json', 'x-supabase-api-version': '2024-01-01' }, body: JSON.stringify(body) });
  const err = (route, status, code, msg) => json(route, status, { code, error_code: code, msg, message: msg });
  const userObj = (email, u) => ({
    id: u.id, aud: 'authenticated', role: 'authenticated', email,
    email_confirmed_at: u.confirmed ? '2026-12-15T00:00:00Z' : null,
    user_metadata: { username: u.username }, app_metadata: { provider: 'email' },
    identities: [{ id: u.id, provider: 'email' }], created_at: '2026-12-15T00:00:00Z',
  });
  const sessionFor = (email, u) => ({
    access_token: 'fake-access-' + u.id, token_type: 'bearer', expires_in: 3600,
    expires_at: Math.floor(Date.now() / 1000) + 3600, refresh_token: 'fake-refresh-' + u.id, user: userObj(email, u),
  });
  const byToken = auth => [...state.users.entries()].find(([, u]) => auth === 'Bearer fake-access-' + u.id);

  async function handler(route) {
    const req = route.request();
    const url = new URL(req.url());
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    if (state.offline) return route.abort('internetdisconnected');
    const body = req.postData() ? JSON.parse(req.postData()) : {};
    state.calls.push({ method: req.method(), path: url.pathname + url.search, body, apikey: req.headers().apikey });
    const p = url.pathname;
    if (p === '/auth/v1/signup') {
      if (!body.password || body.password.length < 6) return err(route, 422, 'weak_password', 'Password should be at least 6 characters.');
      const existing = state.users.get(body.email);
      if (existing) {
        if (state.confirmEmails) return json(route, 200, { ...userObj(body.email, existing), identities: [] });
        return err(route, 422, 'user_already_exists', 'User already registered');
      }
      const u = { id: crypto.randomUUID(), password: body.password, confirmed: !state.confirmEmails, username: body.data?.username };
      state.users.set(body.email, u);
      return json(route, 200, state.confirmEmails ? userObj(body.email, u) : sessionFor(body.email, u));
    }
    if (p === '/auth/v1/token' && url.searchParams.get('grant_type') === 'password') {
      const u = state.users.get(body.email);
      if (!u || u.password !== body.password) return err(route, 400, 'invalid_credentials', 'Invalid login credentials');
      if (!u.confirmed) return err(route, 400, 'email_not_confirmed', 'Email not confirmed');
      return json(route, 200, sessionFor(body.email, u));
    }
    if (p === '/auth/v1/token' && url.searchParams.get('grant_type') === 'refresh_token') {
      const hit = [...state.users.entries()].find(([, u]) => body.refresh_token === 'fake-refresh-' + u.id);
      return hit ? json(route, 200, sessionFor(...hit)) : err(route, 400, 'refresh_token_not_found', 'Invalid Refresh Token');
    }
    if (p === '/auth/v1/user') {
      const hit = byToken(req.headers().authorization);
      if (!hit) return err(route, 401, 'bad_jwt', 'invalid JWT');
      if (req.method() === 'PUT') hit[1].password = body.password;
      return json(route, 200, userObj(...hit));
    }
    if (p === '/auth/v1/logout') return route.fulfill({ status: 204, headers: cors });
    if (p === '/auth/v1/recover') return json(route, 200, {});
    if (p === '/rest/v1/profiles') {
      if (state.profileDelay) await new Promise(r => setTimeout(r, state.profileDelay));
      const hit = byToken(req.headers().authorization);
      const rows = hit ? [{ username: hit[1].profileName || hit[1].username, display_name: null, avatar_path: null }] : [];
      return json(route, 200, rows);
    }
    return err(route, 404, 'not_found', 'no mock for ' + p);
  }
  return { state, handler };
}

module.exports = { startServer, fakeSupabase, SUPA, SITE };
