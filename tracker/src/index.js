// Year in sound background tracker.
// Every 30 minutes it saves each signed-up user's recently played Spotify tracks.
// Stored per user: a random id, a hash of their access key, their Spotify refresh token,
// and for each play: time, track name, artist name and track length. Nothing else.
const SPD = 'https://api.spotify.com/v1';
const ACCD = 'https://accounts.spotify.com/api/token';
const enc = new TextEncoder();
const hex = b => [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join('');
const sha = async s => hex(await crypto.subtle.digest('SHA-256', enc.encode(s)));
const rnd = n => hex(crypto.getRandomValues(new Uint8Array(n)));

function cors(env, req) {
  const o = req.headers.get('Origin') || '';
  const ok = (env.ALLOWED_ORIGINS || '').split(',').map(x => x.trim()).includes(o);
  return ok ? {
    'Access-Control-Allow-Origin': o,
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Vary': 'Origin',
  } : {};
}
const json = (d, s, h) => new Response(JSON.stringify(d), { status: s || 200, headers: { 'Content-Type': 'application/json', ...h } });

async function refresh(env, u) {
  const r = await fetch(env.SPOTIFY_ACCOUNTS || ACCD, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: u.refresh, client_id: env.SPOTIFY_CLIENT_ID }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) {
    if (j.error === 'invalid_grant') await env.DB.prepare('UPDATE users SET disabled=1 WHERE uid=?').bind(u.uid).run();
    throw new Error('refresh ' + r.status + ' ' + (j.error || ''));
  }
  u.access = j.access_token;
  u.exp = Date.now() + (j.expires_in - 60) * 1000;
  if (j.refresh_token) u.refresh = j.refresh_token;
  await env.DB.prepare('UPDATE users SET access=?, exp=?, refresh=? WHERE uid=?').bind(u.access, u.exp, u.refresh, u.uid).run();
  return u;
}
const access = (env, u) => (u.access && u.exp > Date.now()) ? u : refresh(env, u);

async function auth(env, req) {
  const m = (req.headers.get('Authorization') || '').match(/^Bearer ([a-f0-9]{16})\.([a-f0-9]{64})$/);
  if (!m) return null;
  const u = await env.DB.prepare('SELECT * FROM users WHERE uid=?').bind(m[1]).first();
  if (!u || u.key_hash !== await sha(m[2])) return null;
  return u;
}

async function collect(env, u) {
  u = await access(env, u);
  const r = await fetch((env.SPOTIFY_API || SPD) + '/me/player/recently-played?limit=50' + (u.last_t ? '&after=' + u.last_t : ''), {
    headers: { Authorization: 'Bearer ' + u.access },
  });
  if (r.status === 401) { u.exp = 0; await refresh(env, u); return 0; }
  if (!r.ok) throw new Error('recently-played ' + r.status);
  const j = await r.json();
  const items = (j.items || []).filter(x => x.track && x.track.artists && x.track.artists[0] && x.played_at);
  if (!items.length) return 0;
  const ins = env.DB.prepare('INSERT OR IGNORE INTO plays(uid,t,ms,tr,ar) VALUES(?,?,?,?,?)');
  const q = items.map(x => ins.bind(u.uid, Date.parse(x.played_at), x.track.duration_ms || 0, x.track.name, x.track.artists[0].name));
  q.push(env.DB.prepare('UPDATE users SET last_t=? WHERE uid=?').bind(Math.max(...items.map(x => Date.parse(x.played_at))), u.uid));
  await env.DB.batch(q);
  return items.length;
}

export default {
  async fetch(req, env) {
    const h = cors(env, req);
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: h });
    const url = new URL(req.url);
    try {
      if (url.pathname === '/' ) return json({ ok: true, service: 'Year in sound tracker' }, 200, h);
      if (url.pathname === '/register' && req.method === 'POST') {
        const b = await req.json().catch(() => ({}));
        if (!b.refresh_token || typeof b.refresh_token !== 'string') return json({ error: 'missing refresh_token' }, 400, h);
        const c = await env.DB.prepare('SELECT COUNT(*) AS c FROM users').first();
        if (c.c >= (+env.MAX_USERS || 25)) return json({ error: 'full' }, 403, h);
        const uid = rnd(8), key = rnd(32);
        await env.DB.prepare('INSERT INTO users(uid,key_hash,refresh,access,exp,last_t,created,disabled) VALUES(?,?,?,?,0,0,?,0)')
          .bind(uid, await sha(key), b.refresh_token, '', Date.now()).run();
        let u = await env.DB.prepare('SELECT * FROM users WHERE uid=?').bind(uid).first();
        try { u = await refresh(env, u); } catch (e) {
          await env.DB.prepare('DELETE FROM users WHERE uid=?').bind(uid).run();
          return json({ error: 'Spotify did not accept the sign-in. Connect Spotify again and retry.' }, 400, h);
        }
        try { await collect(env, u); } catch (e) {}
        return json({ uid, key, access_token: u.access, exp: u.exp }, 200, h);
      }
      const u = await auth(env, req);
      if (!u) return json({ error: 'unauthorized' }, 401, h);
      if (url.pathname === '/token' && req.method === 'POST') {
        if (u.disabled) return json({ error: 'disabled' }, 410, h);
        const v = await access(env, u);
        return json({ access_token: v.access, exp: v.exp }, 200, h);
      }
      if (url.pathname === '/plays' && req.method === 'GET') {
        const since = +url.searchParams.get('since') || 0;
        const r = await env.DB.prepare('SELECT t, ms, tr, ar FROM plays WHERE uid=? AND t>? ORDER BY t LIMIT 5000').bind(u.uid, since).all();
        return json({ plays: r.results, disabled: !!u.disabled }, 200, h);
      }
      if (url.pathname === '/delete' && req.method === 'POST') {
        await env.DB.batch([
          env.DB.prepare('DELETE FROM plays WHERE uid=?').bind(u.uid),
          env.DB.prepare('DELETE FROM users WHERE uid=?').bind(u.uid),
        ]);
        return json({ ok: true }, 200, h);
      }
      return json({ error: 'not found' }, 404, h);
    } catch (e) {
      return json({ error: String(e && e.message || e) }, 500, h);
    }
  },
  async scheduled(event, env) {
    const r = await env.DB.prepare('SELECT * FROM users WHERE disabled=0').all();
    for (const u of r.results) {
      try { await collect(env, u); } catch (e) { console.log(u.uid, e.message); }
    }
  },
};
