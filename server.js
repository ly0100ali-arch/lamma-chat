const express = require('express'), cookieParser = require('cookie-parser'), crypto = require('crypto'), path = require('path');
const db = require('./db');
const INVITE = (process.env.INVITE_CODE || '').trim();
const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '20kb' }));
app.use(cookieParser());
app.use((req, res, next) => { res.set('X-Content-Type-Options', 'nosniff'); next(); });

const hash = (pw, salt = crypto.randomBytes(12).toString('hex')) => salt + ':' + crypto.scryptSync(pw, salt, 32).toString('hex');
const check = (pw, st) => { const [s, h] = st.split(':'); const x = crypto.scryptSync(pw, s, 32).toString('hex'); return x.length === h.length && crypto.timingSafeEqual(Buffer.from(x), Buffer.from(h)); };
const hits = new Map();
function limited(key, max, ms) { const n = Date.now(); const a = (hits.get(key) || []).filter(t => n - t < ms); a.push(n); hits.set(key, a); return a.length > max; }
setInterval(() => { const n = Date.now(); for (const [k, a] of hits) if (!a.some(t => n - t < 600000)) hits.delete(k); }, 300000).unref();

function auth(req, res, next) {
  const tok = req.cookies.lm; if (!tok) return res.status(401).json({ error: 'auth' });
  const u = db.prepare('SELECT u.id, u.username, u.nick, u.color FROM lm_sessions s JOIN lm_users u ON u.id=s.user_id WHERE s.token=?').get(tok);
  if (!u) return res.status(401).json({ error: 'auth' });
  req.user = u; next();
}
function startSession(res, uid) {
  const tok = crypto.randomBytes(24).toString('hex');
  db.prepare('INSERT INTO lm_sessions (token,user_id) VALUES (?,?)').run(tok, uid);
  res.cookie('lm', tok, { httpOnly: true, sameSite: 'lax', secure: process.env.NODE_ENV === 'production', maxAge: 90 * 864e5 });
}
const clean = (s, n) => String(s || '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, n);

app.get('/healthz', (q, r) => r.send('ok'));
app.get('/api/config', (q, r) => r.json({ inviteRequired: !!INVITE }));

app.post('/api/signup', (req, res) => {
  if (limited('su' + req.ip, 10, 600000)) return res.status(429).json({ error: 'slow' });
  const username = clean(req.body.username, 20).toLowerCase(), nick = clean(req.body.nick, 24), pw = String(req.body.password || '');
  if (INVITE && String(req.body.invite || '').trim() !== INVITE) return res.status(403).json({ error: 'invite' });
  if (!/^[a-z0-9_]{3,20}$/.test(username)) return res.status(422).json({ error: 'username' });
  if (nick.length < 2) return res.status(422).json({ error: 'nick' });
  if (pw.length < 6) return res.status(422).json({ error: 'password' });
  if (db.prepare('SELECT 1 x FROM lm_users WHERE username=?').get(username)) return res.status(409).json({ error: 'taken' });
  const r = db.prepare('INSERT INTO lm_users (username,nick,pass,color) VALUES (?,?,?,?)').run(username, nick, hash(pw), Math.floor(Math.random() * 8));
  startSession(res, Number(r.lastInsertRowid)); res.json({ ok: true });
});
app.post('/api/login', (req, res) => {
  if (limited('li' + req.ip, 15, 600000)) return res.status(429).json({ error: 'slow' });
  const u = db.prepare('SELECT * FROM lm_users WHERE username=?').get(clean(req.body.username, 20).toLowerCase());
  if (!u || !check(String(req.body.password || ''), u.pass)) return res.status(401).json({ error: 'bad' });
  startSession(res, u.id); res.json({ ok: true });
});
app.post('/api/logout', (req, res) => { if (req.cookies.lm) db.prepare('DELETE FROM lm_sessions WHERE token=?').run(req.cookies.lm); res.clearCookie('lm'); res.json({ ok: true }); });
app.get('/api/me', auth, (req, res) => res.json(req.user));

app.get('/api/rooms', auth, (req, res) => res.json(db.prepare('SELECT id,name FROM lm_rooms ORDER BY id').all()));
app.post('/api/rooms', auth, (req, res) => {
  if (limited('rm' + req.user.id, 10, 3600000)) return res.status(429).json({ error: 'slow' });
  const name = clean(req.body.name, 30); if (name.length < 2) return res.status(422).json({ error: 'name' });
  const r = db.prepare('INSERT INTO lm_rooms (name,created_by) VALUES (?,?)').run(name, req.user.id);
  const room = { id: Number(r.lastInsertRowid), name }; broadcast({ t: 'room', room }); res.json(room);
});
const MSG = 'SELECT m.id,m.room_id,m.user_id,m.body,m.reply_to,m.created_at,u.nick,u.color,r.body rbody,ru.nick rnick FROM lm_msgs m JOIN lm_users u ON u.id=m.user_id LEFT JOIN lm_msgs r ON r.id=m.reply_to LEFT JOIN lm_users ru ON ru.id=r.user_id';
app.get('/api/rooms/:id/messages', auth, (req, res) => {
  const before = Number(req.query.before) || 1e12;
  const rows = db.prepare(MSG + ' WHERE m.room_id=? AND m.id<? ORDER BY m.id DESC LIMIT 50').all(Number(req.params.id), before).reverse();
  res.json(rows);
});
app.post('/api/rooms/:id/messages', auth, (req, res) => {
  if (limited('ms' + req.user.id, 40, 60000)) return res.status(429).json({ error: 'slow' });
  const rid = Number(req.params.id), body = String(req.body.body || '').replace(/\r/g, '').trim().slice(0, 1000);
  if (!body) return res.status(422).json({ error: 'empty' });
  if (!db.prepare('SELECT 1 x FROM lm_rooms WHERE id=?').get(rid)) return res.status(404).json({ error: 'room' });
  let reply = Number(req.body.reply_to) || null;
  if (reply && !db.prepare('SELECT 1 x FROM lm_msgs WHERE id=? AND room_id=?').get(reply, rid)) reply = null;
  const r = db.prepare('INSERT INTO lm_msgs (room_id,user_id,body,reply_to) VALUES (?,?,?,?)').run(rid, req.user.id, body, reply);
  const m = db.prepare(MSG + ' WHERE m.id=?').get(Number(r.lastInsertRowid));
  broadcast({ t: 'msg', m }); res.json(m);
});
app.delete('/api/messages/:id', auth, (req, res) => {
  const m = db.prepare('SELECT * FROM lm_msgs WHERE id=?').get(Number(req.params.id));
  if (!m || m.user_id !== req.user.id) return res.status(404).json({ error: 'nf' });
  db.prepare('DELETE FROM lm_msgs WHERE id=?').run(m.id); broadcast({ t: 'del', id: m.id, room_id: m.room_id }); res.json({ ok: true });
});

// live updates: server-sent events + presence + typing
const clients = new Map(); // res -> user
function broadcast(o) { const s = 'data: ' + JSON.stringify(o) + '\n\n'; for (const r of clients.keys()) r.write(s); }
function presence() { const m = new Map(); for (const u of clients.values()) m.set(u.id, { id: u.id, nick: u.nick, color: u.color }); return [...m.values()]; }
app.get('/api/stream', auth, (req, res) => {
  res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
  res.flushHeaders(); res.write('retry: 2000\n\n');
  clients.set(res, req.user); broadcast({ t: 'presence', users: presence() });
  const ping = setInterval(() => res.write(': ping\n\n'), 20000);
  req.on('close', () => { clearInterval(ping); clients.delete(res); broadcast({ t: 'presence', users: presence() }); });
});
app.post('/api/rooms/:id/typing', auth, (req, res) => { broadcast({ t: 'typing', room_id: Number(req.params.id), id: req.user.id, nick: req.user.nick }); res.json({ ok: true }); });

app.use(express.static(path.join(__dirname, 'public'), { maxAge: '5m' }));
app.use((req, res) => res.status(404).sendFile(path.join(__dirname, 'public', 'index.html')));
const PORT = process.env.PORT || 3040;
app.listen(PORT, () => console.log('Lamma listening on ' + PORT));
