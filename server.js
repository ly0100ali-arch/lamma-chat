const express = require('express'), cookieParser = require('cookie-parser'), crypto = require('crypto'), path = require('path');
const db = require('./db');
const INVITE = (process.env.INVITE_CODE || '').trim();
const OWNER_CODE = (process.env.OWNER_SETUP_CODE || '').trim();
const sameStr = (a, b) => { const x = crypto.createHash('sha256').update(String(a)).digest(), y = crypto.createHash('sha256').update(String(b)).digest(); return crypto.timingSafeEqual(x, y); };
const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);
app.use(express.json({ limit: '400kb' }));
app.use(cookieParser());
app.use((req, res, next) => { res.set('X-Content-Type-Options', 'nosniff'); next(); });

const hash = (pw, salt = crypto.randomBytes(12).toString('hex')) => salt + ':' + crypto.scryptSync(pw, salt, 32).toString('hex');
const check = (pw, st) => { const [s, h] = st.split(':'); const x = crypto.scryptSync(pw, s, 32).toString('hex'); return x.length === h.length && crypto.timingSafeEqual(Buffer.from(x), Buffer.from(h)); };
const hits = new Map();
function limited(key, max, ms) { const n = Date.now(); const a = (hits.get(key) || []).filter(t => n - t < ms); a.push(n); hits.set(key, a); return a.length > max; }
setInterval(() => { const n = Date.now(); for (const [k, a] of hits) if (!a.some(t => n - t < 600000)) hits.delete(k); }, 300000).unref();
const clean = (s, n) => String(s || '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, n);
// display names may carry ornaments and emoji, but never control characters or the bidi overrides
// people use to reorder text and fake someone else's name, and never symbols alone.
const BIDI = /[\u200b-\u200f\u202a-\u202e\u2066-\u2069\u061c\ufeff]/g;
const nickClean = s => String(s || '').replace(BIDI, '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
const nickOk = s => /[\p{L}\p{N}]/u.test(s);
const getSet = k => { const r = db.prepare('SELECT v FROM lm_settings WHERE k=?').get(k); return r ? r.v : null; };
const putSet = (k, v) => db.prepare('INSERT INTO lm_settings (k,v) VALUES (?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v').run(k, String(v));
const inviteCode = () => getSet('invite') || INVITE;
const audit = (uid, action, detail) => db.prepare('INSERT INTO lm_audit (admin,action,detail) VALUES (?,?,?)').run(uid, action, String(detail || '').slice(0, 200));
const today = () => new Date().toISOString().slice(0, 10);

// tiers are earned by activity only: score = messages sent + 10 per active day. Nothing can be bought.
// every 10 points is one level; the seven tiers are level ranges, bronze first, legend last.
const TIERS = [
  { key: 'bronze', from: 1, to: 5, name: 'برونزي', label: 'مبتدئ' },
  { key: 'silver', from: 6, to: 10, name: 'فضي', label: 'متفاعل' },
  { key: 'gold', from: 11, to: 20, name: 'ذهبي', label: 'متميز' },
  { key: 'platinum', from: 21, to: 30, name: 'بلاتيني', label: '' },
  { key: 'diamond', from: 31, to: 40, name: 'ماسي', label: '' },
  { key: 'elite', from: 41, to: 50, name: 'النخبة', label: '' },
  { key: 'legend', from: 51, to: 99999, name: 'أسطوري', label: '' },
];
function tierOf(u) {
  const score = Math.max(0, (u.msg_count || 0) + 10 * (u.active_days || 0) + (u.bonus || 0));
  const level = Math.floor(score / 10) + 1;
  let i = 0; TIERS.forEach((t, k) => { if (level >= t.from) i = k; });
  const t = TIERS[i], next = TIERS[i + 1];
  return { score, level, tier: t.key, tier_name: t.name, tier_label: t.label, next: next ? { name: next.name, min: next.from * 10, level: next.from } : null };
}
// ---------- rewards: box items unlocked by tier, a coin shop, and wavio coins ----------
// coins are virtual and stay inside the site: no real money in, no cash out, nothing here costs Ali anything.
const parseCos = s => { try { return JSON.parse(s || '{}'); } catch { return {}; } };
const KINDNAME = { frame: 'إطارات', name: 'ألوان الأسماء', bg: 'خلفيات الملف', badge: 'شارات', theme: 'ثيمات المحادثة', title: 'ألقاب', stickers: 'ملصقات' };
const BOXITEMS = [
  { key: 'b1r', tier: 1, src: 'rank', kind: 'frame', value: 'bronze', name: 'إطار برونزي' },
  { key: 'b1c1', tier: 1, src: 'ch1', kind: 'title', value: 'مبتدئ', name: 'لقب مبتدئ' },
  { key: 'b1c2', tier: 1, src: 'ch2', kind: 'badge', value: '◆', name: 'شارة ◆' },
  { key: 'b2r', tier: 2, src: 'rank', kind: 'name', value: '#a9b4c2', name: 'لون فضي' },
  { key: 'b2c1', tier: 2, src: 'ch1', kind: 'frame', value: 'silver', name: 'إطار فضي' },
  { key: 'b2c2', tier: 2, src: 'ch2', kind: 'title', value: 'متفاعل', name: 'لقب متفاعل' },
  { key: 'b3r', tier: 3, src: 'rank', kind: 'theme', value: 'gold', name: 'ثيم ذهبي' },
  { key: 'b3c1', tier: 3, src: 'ch1', kind: 'bg', value: 'gold', name: 'خلفية ذهبية' },
  { key: 'b3c2', tier: 3, src: 'ch2', kind: 'stickers', value: 'gold', name: 'ملصقات ذهبية' },
  { key: 'b4r', tier: 4, src: 'rank', kind: 'frame', value: 'platinum', name: 'إطار بلاتيني' },
  { key: 'b4c1', tier: 4, src: 'ch1', kind: 'name', value: '#58c8d6', name: 'لون بلاتيني' },
  { key: 'b4c2', tier: 4, src: 'ch2', kind: 'title', value: 'متميز', name: 'لقب متميز' },
  { key: 'b5r', tier: 5, src: 'rank', kind: 'bg', value: 'diamond', name: 'خلفية ماسية' },
  { key: 'b5c1', tier: 5, src: 'ch1', kind: 'stickers', value: 'diamond', name: 'ملصقات ماسية' },
  { key: 'b5c2', tier: 5, src: 'ch2', kind: 'badge', value: '❖', name: 'شارة ❖' },
  { key: 'b6r', tier: 6, src: 'rank', kind: 'frame', value: 'elite', name: 'إطار النخبة' },
  { key: 'b6c1', tier: 6, src: 'ch1', kind: 'theme', value: 'elite', name: 'ثيم النخبة' },
  { key: 'b6c2', tier: 6, src: 'ch2', kind: 'title', value: 'النخبة', name: 'لقب النخبة' },
  { key: 'b7r', tier: 7, src: 'rank', kind: 'bg', value: 'legend', name: 'خلفية أسطورية' },
  { key: 'b7c1', tier: 7, src: 'ch1', kind: 'name', value: '#ff7a59', name: 'لون أسطوري' },
  { key: 'b7c2', tier: 7, src: 'ch2', kind: 'title', value: 'أسطورة', name: 'لقب أسطورة' },
];
// a tier unlocks the right to buy; coins are what you pay. two items cost nothing so a new member has something.
const SHOP = [
  { key: 's_bd_star', tier: 1, kind: 'badge', value: '★', name: 'شارة ★', price: 0 },
  { key: 's_ti_rookie', tier: 1, kind: 'title', value: 'عضو جديد', name: 'لقب عضو جديد', price: 0 },
  { key: 's_ti_friend', tier: 1, kind: 'title', value: 'صاحب', name: 'لقب صاحب', price: 150 },
  { key: 's_nm_teal', tier: 1, kind: 'name', value: '#7ee0d3', name: 'لون تركواز', price: 200 },
  { key: 's_bg_slate', tier: 1, kind: 'bg', value: 'slate', name: 'خلفية رمادية', price: 250 },
  { key: 's_fr_gold', tier: 1, kind: 'frame', value: 'gold', name: 'إطار ذهبي', price: 350 },
  { key: 's_bd_leaf', tier: 1, kind: 'badge', value: '❁', name: 'شارة ❁', price: 300 },
  { key: 's_nm_pink', tier: 2, kind: 'name', value: '#ff8fab', name: 'لون وردي', price: 450 },
  { key: 's_stk_sea', tier: 2, kind: 'stickers', value: 'sea', name: 'ملصقات بحرية', price: 400 },
  { key: 's_th_sea', tier: 2, kind: 'theme', value: 'sea', name: 'ثيم بحري', price: 500 },
  { key: 's_fr_dia', tier: 3, kind: 'frame', value: 'diamond', name: 'إطار ماسي', price: 700 },
  { key: 's_bg_violet', tier: 3, kind: 'bg', value: 'violet', name: 'خلفية بنفسجي', price: 800 },
  { key: 's_th_rose', tier: 3, kind: 'theme', value: 'rose', name: 'ثيم وردي', price: 900 },
  { key: 's_fr_leg', tier: 4, kind: 'frame', value: 'legend', name: 'إطار أسطوري', price: 1200 },
  { key: 's_fr_crown', tier: 2, kind: 'frame', value: 'crown', name: 'إطار التاج', price: 950 },
  { key: 's_fr_laurel', tier: 2, kind: 'frame', value: 'laurel', name: 'إطار الغار', price: 800 },
  { key: 's_fr_halo', tier: 3, kind: 'frame', value: 'halo', name: 'إطار الهالة', price: 1000 },
  { key: 's_fr_wings', tier: 3, kind: 'frame', value: 'wings', name: 'إطار الأجنحة', price: 1100 },
  { key: 's_fr_thorn', tier: 4, kind: 'frame', value: 'thorn', name: 'إطار الأشواك', price: 1300 },
  { key: 'd1', tier: 1, kind: 'deco', value: 'd1', name: 'زخرفة ❦', price: 200 },
  { key: 'd2', tier: 1, kind: 'deco', value: 'd2', name: 'زخرفة ✦', price: 250 },
  { key: 'd3', tier: 2, kind: 'deco', value: 'd3', name: 'زخرفة ❖', price: 300 },
  { key: 'd4', tier: 2, kind: 'deco', value: 'd4', name: 'زخرفة ✿', price: 300 },
  { key: 'd5', tier: 2, kind: 'deco', value: 'd5', name: 'زخرفة ★', price: 400 },
  { key: 'd6', tier: 2, kind: 'deco', value: 'd6', name: 'زخرفة ✧', price: 350 },
  { key: 's_bo_post', tier: 1, kind: 'boost', value: 'post', name: 'تعزيز منشورك', price: 150 },
  { key: 's_bo_group', tier: 1, kind: 'boost', value: 'group', name: 'تعزيز مجموعتك', price: 250 },
];
const CHAL = [
  { tier: 1, ch1: { kind: 'msgs', goal: 10, label: 'ابعت 10 رسايل' }, ch2: { kind: 'days', goal: 2, label: 'ادخل يومين' } },
  { tier: 2, ch1: { kind: 'msgs', goal: 60, label: 'ابعت 60 رسالة' }, ch2: { kind: 'reacts', goal: 10, label: 'اعمل 10 تفاعلات' } },
  { tier: 3, ch1: { kind: 'msgs', goal: 150, label: 'ابعت 150 رسالة' }, ch2: { kind: 'days', goal: 7, label: 'ادخل 7 أيام' } },
  { tier: 4, ch1: { kind: 'msgs', goal: 300, label: 'ابعت 300 رسالة' }, ch2: { kind: 'reacts', goal: 40, label: 'اعمل 40 تفاعل' } },
  { tier: 5, ch1: { kind: 'msgs', goal: 600, label: 'ابعت 600 رسالة' }, ch2: { kind: 'groups', goal: 2, label: 'خليك عضو في مجموعتين' } },
  { tier: 6, ch1: { kind: 'msgs', goal: 1000, label: 'ابعت 1000 رسالة' }, ch2: { kind: 'days', goal: 30, label: 'ادخل 30 يوم' } },
  { tier: 7, ch1: { kind: 'msgs', goal: 2000, label: 'ابعت 2000 رسالة' }, ch2: { kind: 'reacts', goal: 150, label: 'اعمل 150 تفاعل' } },
];
const STICKERS = {
  gold: ['✨', '🌟', '💫', '🪙', '🏅', '🎊'],
  diamond: ['💎', '🔷', '🫧', '🛡️', '🔹', '❄️'],
  sea: ['🌊', '🐚', '🐬', '⚓', '🐠', '🫧'],
};
const tierIdx = u => TIERS.findIndex(t => t.key === tierOf(u).tier);
const coinsOf = uid => db.prepare('SELECT COALESCE(SUM(delta),0) s FROM lm_coins WHERE user_id=?').get(uid).s;
const coinAdd = (uid, delta, reason) => db.prepare('INSERT INTO lm_coins (user_id,delta,reason) VALUES (?,?,?)').run(uid, delta, String(reason).slice(0, 80));
const coinsToday = uid => db.prepare("SELECT COALESCE(SUM(delta),0) s FROM lm_coins WHERE user_id=? AND delta>0 AND date(created_at)=date('now')").get(uid).s;
const progressOf = uid => {
  const u = db.prepare(`SELECT ${U_COLS} FROM lm_users WHERE id=?`).get(uid);
  return {
    msgs: u.msg_count || 0, days: u.active_days || 0,
    reacts: db.prepare('SELECT COUNT(*) n FROM lm_reacts WHERE user_id=?').get(uid).n,
    groups: db.prepare("SELECT COUNT(*) n FROM lm_members m JOIN lm_rooms r ON r.id=m.room_id WHERE m.user_id=? AND r.kind='group'").get(uid).n,
  };
};
// aliased on purpose: the Turso/libsql driver hands back a bare `key` column as KEY, which made every
// owned item read as not owned on the live site (buy looked dead, equip answered "owned").
const ownedSet = uid => new Set(db.prepare('SELECT key AS k FROM lm_rewards WHERE user_id=?').all(uid).map(r => r.k));
// coins from messages: one per message, but never faster than one every 20s and never more than 200 a day.
const coinStamp = new Map();
function coinForMessage(uid, kind) {
  if (kind === 'dm') return;                                  // no earning in DMs, so nobody farms a second account
  const now = Date.now(), last = coinStamp.get(uid) || 0;
  if (now - last < 20000) return; coinStamp.set(uid, now);
  if (coinsToday(uid) >= 200) return;
  coinAdd(uid, 1, 'رسالة في غرفة');
}
const pub = u => ({ id: u.id, nick: u.nick, color: u.color, role: u.role, verified: !!u.verified, avatar: u.avatar || '', cos: parseCos(u.cos), ...tierOf(u) });
const U_COLS = 'id,username,nick,color,role,banned,msg_count,active_days,bonus,status,verified,hide_online,dm_policy,cos,seen_tier,avatar';

function auth(req, res, next) {
  const tok = req.cookies.lm; if (!tok) return res.status(401).json({ error: 'auth' });
  const u = db.prepare(`SELECT u.${U_COLS.split(',').join(',u.')} FROM lm_sessions s JOIN lm_users u ON u.id=s.user_id WHERE s.token=?`).get(tok);
  if (!u) return res.status(401).json({ error: 'auth' });
  if (u.banned) return res.status(403).json({ error: 'banned' });
  req.user = u; next();
}
// ---------- three separate systems, never mixed ----------
// LEVEL: points, only ever a number on the profile. RANK: the seven tiers, cosmetic only.
// ROLE: the only thing that grants permission, and it is granted ONLY from the admin panel.
// Nothing earned by points, badges or rank can ever change a role.
const ROLES = { member: 0, moderator: 1, admin: 2, owner: 3 };
const ROLE_NAME = { member: 'عضو', moderator: 'مشرف', admin: 'أدمن', owner: 'صاحب الموقع' };
// action -> the lowest role that may do it
const CAN = {
  'reports.view': 1, 'reports.resolve': 1, 'msgs.delete': 1, 'msgs.pin': 1,
  'msgs.announce': 2, 'users.view': 2, 'users.ban': 2, 'users.verify': 2, 'users.bonus': 2,
  'users.mute': 1, 'users.purge': 2, 'groups.manage': 2, 'rooms.manage': 2,
  'stats.view': 2, 'audit.view': 2, 'export': 2, 'invite': 2,
  'roles.grant': 3, 'settings.owner': 3, 'shop.free': 2, 'gifts.grant': 2
};
const roleOf = u => (u && ROLES[u.role] !== undefined) ? u.role : 'member';
const can = (u, action) => ROLES[roleOf(u)] >= (CAN[action] === undefined ? 3 : CAN[action]);
const need = action => (req, res, next) => can(req.user, action) ? next() : res.status(403).json({ error: 'owner' });
const owner = need('settings.owner');
function startSession(res, uid) {
  const tok = crypto.randomBytes(24).toString('hex');
  db.prepare('INSERT INTO lm_sessions (token,user_id) VALUES (?,?)').run(tok, uid);
  res.cookie('lm', tok, { httpOnly: true, sameSite: 'lax', secure: process.env.NODE_ENV === 'production', maxAge: 90 * 864e5 });
}
function touchDay(u) { const d = today(); const r = db.prepare('SELECT last_day FROM lm_users WHERE id=?').get(u.id); if (r && r.last_day !== d) { db.prepare('UPDATE lm_users SET last_day=?, active_days=active_days+1 WHERE id=?').run(d, u.id); coinAdd(u.id, 20, 'يوم نشط'); } }

app.get('/healthz', (q, r) => r.send('ok'));
app.get('/api/config', (q, r) => r.json({ inviteRequired: false, ownerClaimable: !!OWNER_CODE && !db.prepare("SELECT 1 x FROM lm_users WHERE role='owner'").get(), tiers: TIERS }));
app.get('/api/tiers', auth, (q, r) => r.json(TIERS));

app.post('/api/signup', (req, res) => {
  if (limited('su' + req.ip, 10, 600000) || limited('suall', 60, 3600000)) return res.status(429).json({ error: 'slow' });
  const username = clean(req.body.username, 20).toLowerCase(), nick = nickClean(req.body.nick).slice(0, 24), pw = String(req.body.password || '');
  if (!nick.length || !nickOk(nick)) return res.status(422).json({ error: 'nick' });
  // the owner role is claimed only with the separate one-time setup code, and only while no owner exists
  const claim = String(req.body.owner_code || '').trim();
  let verified = 0;
  const noOwner = !db.prepare("SELECT 1 x FROM lm_users WHERE role='owner'").get();
  const wantsOwner = !!claim;
  if (wantsOwner) { if (!OWNER_CODE || !noOwner || !sameStr(claim, OWNER_CODE)) return res.status(403).json({ error: 'owner_code' }); }
  else { if (getSet('closed') === '1') return res.status(403).json({ error: 'closed' }); const given = String(req.body.invite || '').trim(); if (given) { if (!inviteCode() || !sameStr(given, inviteCode())) return res.status(403).json({ error: 'invite' }); verified = 1; } }
  if (!/^[a-z0-9_]{3,20}$/.test(username)) return res.status(422).json({ error: 'username' });
  if (nick.length < 2) return res.status(422).json({ error: 'nick' });
  if (pw.length < 6) return res.status(422).json({ error: 'password' });
  if (db.prepare('SELECT 1 x FROM lm_users WHERE username=?').get(username)) return res.status(409).json({ error: 'taken' });
  const r = db.prepare('INSERT INTO lm_users (username,nick,pass,color,role,last_day,active_days,verified) VALUES (?,?,?,?,?,?,1,?)').run(username, nick, hash(pw), Math.floor(Math.random() * 8), wantsOwner ? 'owner' : 'member', today(), verified);
  startSession(res, Number(r.lastInsertRowid)); broadcast({ t: 'users' }); res.json({ ok: true });
});
app.post('/api/login', (req, res) => {
  if (limited('li' + req.ip, 15, 600000)) return res.status(429).json({ error: 'slow' });
  const u = db.prepare('SELECT * FROM lm_users WHERE username=?').get(clean(req.body.username, 20).toLowerCase());
  if (!u || !check(String(req.body.password || ''), u.pass)) return res.status(401).json({ error: 'bad' });
  if (u.banned) return res.status(403).json({ error: 'banned' });
  startSession(res, u.id); res.json({ ok: true });
});
app.post('/api/logout', (req, res) => { if (req.cookies.lm) db.prepare('DELETE FROM lm_sessions WHERE token=?').run(req.cookies.lm); res.clearCookie('lm'); res.json({ ok: true }); });
app.get('/api/me', auth, (req, res) => {
  touchDay(req.user);
  const u = db.prepare(`SELECT ${U_COLS} FROM lm_users WHERE id=?`).get(req.user.id);
  const idx = tierIdx(u); let up = null;
  if (idx > (u.seen_tier || 0)) {
    for (let k = (u.seen_tier || 0) + 1; k <= idx; k++) { const nm = TIERS[k].name; if (!db.prepare('SELECT 1 x FROM lm_coins WHERE user_id=? AND reason=?').get(u.id, 'ترقية رتبة ' + nm)) coinAdd(u.id, 50, 'ترقية رتبة ' + nm); }
    up = { tier: TIERS[idx].key, name: TIERS[idx].name, key: 'b' + (idx + 1) + 'r' };
    db.prepare('UPDATE lm_users SET seen_tier=? WHERE id=?').run(idx, u.id);
  }
  const owned = ownedSet(u.id), cos = parseCos(u.cos), extra = [];
  for (const k of owned) { const it = BOXITEMS.find(x => x.key === k) || SHOP.find(x => x.key === k); if (it && it.kind === 'stickers' && STICKERS[it.value]) extra.push(...STICKERS[it.value]); }
  res.json({ ...pub(u), username: u.username, hide_online: !!u.hide_online, dm_policy: u.dm_policy, coins: coinsOf(u.id), unlimited: can(u, 'shop.free'), cos, up, stickers: [...new Set(extra)], role_name: ROLE_NAME[roleOf(u)], perms: Object.fromEntries(Object.keys(CAN).map(k => [k, can(u, k)])) });
});
app.get('/api/profile/:id', auth, (req, res) => {
  const u = db.prepare(`SELECT ${U_COLS},bio,created_at FROM lm_users WHERE id=? AND banned=0`).get(Number(req.params.id)); if (!u) return res.status(404).json({ error: 'nf' });
  const online = [...clients.values()].some(c => c.id === u.id);
  res.json({ ...pub(u), username: u.username, bio: u.bio, status: u.status, joined: u.created_at, online, role_name: ROLE_NAME[roleOf(u)] });
});
app.post('/api/me', auth, (req, res) => {
  if (req.body.bio !== undefined) db.prepare('UPDATE lm_users SET bio=? WHERE id=?').run(clean(req.body.bio, 200), req.user.id);
  if (req.body.status !== undefined) db.prepare('UPDATE lm_users SET status=? WHERE id=?').run(clean(req.body.status, 40), req.user.id);
  const nick = nickClean(req.body.nick).slice(0, 24); if (!nick.length || !nickOk(nick)) return res.status(422).json({ error: 'nick' });
  db.prepare('UPDATE lm_users SET nick=? WHERE id=?').run(nick, req.user.id); if (Number.isInteger(req.body.color)) db.prepare('UPDATE lm_users SET color=? WHERE id=?').run(((req.body.color % 8) + 8) % 8, req.user.id);
  broadcast({ t: 'users' }); res.json({ ok: true });
});
// profile picture: one small square jpeg made on the phone, stored on the user (not on each message)
app.post('/api/me/avatar', auth, (req, res) => {
  const img = String(req.body.img || '');
  if (img && (!/^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(img) || img.length > 150000)) return res.status(422).json({ error: 'img' });
  db.prepare('UPDATE lm_users SET avatar=? WHERE id=?').run(img, req.user.id);
  broadcast({ t: 'users' });
  res.json({ ok: true, avatar: img });
});
app.post('/api/password', auth, (req, res) => {
  const u = db.prepare('SELECT pass FROM lm_users WHERE id=?').get(req.user.id);
  if (!check(String(req.body.current || ''), u.pass)) return res.status(401).json({ error: 'bad' });
  const pw = String(req.body.password || ''); if (pw.length < 6) return res.status(422).json({ error: 'password' });
  db.prepare('UPDATE lm_users SET pass=? WHERE id=?').run(hash(pw), req.user.id);
  db.prepare('DELETE FROM lm_sessions WHERE user_id=? AND token!=?').run(req.user.id, req.cookies.lm); res.json({ ok: true });
});
app.post('/api/verify', auth, (req, res) => {
  if (limited('vf' + req.user.id, 10, 3600000)) return res.status(429).json({ error: 'slow' });
  const given = String(req.body.code || '').trim();
  if (!given || !inviteCode() || !sameStr(given, inviteCode())) return res.status(403).json({ error: 'invite' });
  db.prepare('UPDATE lm_users SET verified=1 WHERE id=?').run(req.user.id); broadcast({ t: 'users' }); res.json({ ok: true });
});
app.get('/api/users', auth, (req, res) => {
  const on = new Set([...clients.values()].map(u => u.id));
  res.json(db.prepare(`SELECT ${U_COLS} FROM lm_users WHERE banned=0 ORDER BY nick`).all().map(u => ({ ...pub(u), online: u.hide_online ? false : on.has(u.id) })));
});

// قائمة الأثرياء: ranked by coins GIVEN as gifts (not by balance), balance breaks ties
// المحفوظة: رسالة بتحفظها لنفسك
app.get('/api/saved', auth, (req, res) => {
  const rows = db.prepare(`SELECT s.msg_id AS id, m.body AS body, m.created_at AS created_at, m.room_id AS room_id,
    u.nick AS nick, r.name AS room FROM lm_saved s JOIN lm_msgs m ON m.id=s.msg_id
    JOIN lm_users u ON u.id=m.user_id JOIN lm_rooms r ON r.id=m.room_id
    WHERE s.user_id=? AND m.deleted=0 ORDER BY s.created_at DESC, s.msg_id DESC LIMIT 100`).all(req.user.id);
  res.json({ items: rows });
});
app.post('/api/saved', auth, (req, res) => {
  const id = Number(req.body.msg_id || 0);
  const m = db.prepare('SELECT id, room_id FROM lm_msgs WHERE id=? AND deleted=0').get(id);
  if (!m || !canAccess(req.user.id, m.room_id)) return res.status(404).json({ error: 'nf' });
  db.prepare('INSERT OR IGNORE INTO lm_saved (user_id,msg_id) VALUES (?,?)').run(req.user.id, id);
  res.json({ ok: true });
});
app.delete('/api/saved/:id', auth, (req, res) => {
  db.prepare('DELETE FROM lm_saved WHERE user_id=? AND msg_id=?').run(req.user.id, Number(req.params.id));
  res.json({ ok: true });
});
app.get('/api/rich', auth, (req, res) => {
  const rows = db.prepare(`SELECT u.id,u.nick,u.color,u.role,u.verified,u.cos,u.msg_count,u.active_days,u.bonus,
    COALESCE((SELECT SUM(-c.delta) FROM lm_coins c WHERE c.user_id=u.id AND c.delta<0 AND c.reason LIKE 'هدية لـ%'),0) spent,
    COALESCE((SELECT SUM(c.delta) FROM lm_coins c WHERE c.user_id=u.id),0) balance
    FROM lm_users u WHERE u.banned=0 ORDER BY spent DESC, balance DESC, u.id ASC LIMIT 50`).all();
  res.json(rows.map((r, i) => ({ ...pub(r), rank: i + 1, spent: r.spent, balance: r.balance })));
});
app.get('/api/leaderboard', auth, (req, res) => {
  const on = new Set([...clients.values()].map(u => u.id));
  const rows = db.prepare(`SELECT ${U_COLS} FROM lm_users WHERE banned=0`).all().map(u => ({ ...pub(u), online: on.has(u.id) }));
  rows.sort((a, b) => b.score - a.score || a.nick.localeCompare(b.nick)); res.json(rows.slice(0, 50));
});

// rooms: public rooms plus 1:1 chats the user is part of
function canAccess(userId, roomId) {
  const r = db.prepare('SELECT kind FROM lm_rooms WHERE id=?').get(roomId); if (!r) return false;
  if (r.kind === 'room') return true;
  if (r.kind === 'group') return !!db.prepare('SELECT 1 x FROM lm_members WHERE room_id=? AND user_id=?').get(roomId, userId);
  return !!db.prepare('SELECT 1 x FROM lm_dm WHERE room_id=? AND (a=? OR b=?)').get(roomId, userId, userId);
}
function pinOf(rid) { const r = db.prepare('SELECT pinned FROM lm_rooms WHERE id=?').get(rid); if (!r || !r.pinned) return null; return db.prepare('SELECT m.id,m.body,m.img,u.nick FROM lm_msgs m JOIN lm_users u ON u.id=m.user_id WHERE m.id=?').get(r.pinned) || null; }
app.get('/api/rooms', auth, (req, res) => {
  const me = req.user.id;
  const rooms = db.prepare("SELECT id,name FROM lm_rooms WHERE kind='room' ORDER BY id").all();
  const dms = db.prepare("SELECT d.room_id id, u.id uid, u.nick name, u.color FROM lm_dm d JOIN lm_users u ON u.id = CASE WHEN d.a=? THEN d.b ELSE d.a END WHERE d.a=? OR d.b=?").all(me, me, me);
  const unread = id => db.prepare('SELECT COUNT(*) c FROM lm_msgs m WHERE m.room_id=? AND m.user_id!=? AND m.id>COALESCE((SELECT last_id FROM lm_reads WHERE user_id=? AND room_id=?),0)').get(id, me, me, id).c;
  const groups = db.prepare("SELECT r.id,r.name FROM lm_rooms r JOIN lm_members m ON m.room_id=r.id WHERE r.kind='group' AND m.user_id=? ORDER BY (r.boost_until > CAST(strftime('%s','now') AS INTEGER)*1000) DESC, r.id").all(me);
  res.json({ groups: groups.map(g => ({ ...g, group: true, unread: unread(g.id) })), rooms: rooms.map(r => ({ ...r, unread: unread(r.id), pin: pinOf(r.id) })), dms: dms.map(d => ({ ...d, unread: unread(d.id) })) });
});
app.post('/api/rooms', auth, (req, res) => {
  if (limited('rm' + req.user.id, 10, 3600000)) return res.status(429).json({ error: 'slow' });
  const name = clean(req.body.name, 30); if (name.length < 2) return res.status(422).json({ error: 'name' });
  const r = db.prepare('INSERT INTO lm_rooms (name,created_by) VALUES (?,?)').run(name, req.user.id);
  const room = { id: Number(r.lastInsertRowid), name, unread: 0 }; broadcast({ t: 'room', room }); res.json(room);
});
// private groups are admin-only: the owner creates one, and only he adds or removes members.
// members who are not in a group never see it or the option to create one.
app.post('/api/groups', auth, need('groups.manage'), (req, res) => {
  if (limited('gc' + req.user.id, 10, 3600000)) return res.status(429).json({ error: 'slow' });
  const name = clean(req.body.name, 30);
  if (name.length < 2) return res.status(422).json({ error: 'name' });
  const r = db.prepare("INSERT INTO lm_rooms (name,kind,created_by) VALUES (?,'group',?)").run(name, req.user.id);
  const id = Number(r.lastInsertRowid); db.prepare('INSERT INTO lm_members (room_id,user_id) VALUES (?,?)').run(id, req.user.id);
  audit(req.user.id, 'إنشاء مجموعة خاصة', name);
  res.json({ id, name, group: true, unread: 0 });
});
app.post('/api/groups/:id/members', auth, need('groups.manage'), (req, res) => {
  const id = Number(req.params.id);
  if (!db.prepare("SELECT 1 x FROM lm_rooms WHERE id=? AND kind='group'").get(id)) return res.status(404).json({ error: 'nf' });
  const un = String(req.body.username || '').trim().replace(/^@/, '').toLowerCase();
  if (!un) return res.status(422).json({ error: 'nouser' });
  const u = db.prepare('SELECT id,nick FROM lm_users WHERE lower(username)=? AND banned=0').get(un);
  if (!u) return res.status(422).json({ error: 'nouser' });
  if (db.prepare('SELECT 1 x FROM lm_members WHERE room_id=? AND user_id=?').get(id, u.id)) return res.status(409).json({ error: 'already' });
  db.prepare('INSERT INTO lm_members (room_id,user_id) VALUES (?,?)').run(id, u.id);
  // a join line in the room: a message row with kind='join' and no body, so it renders as one quiet line
  const jr = db.prepare("INSERT INTO lm_msgs (room_id,user_id,body,kind) VALUES (?,?,'','join')").run(id, u.id);
  const jm = shape(db.prepare(MSG + ' WHERE m.id=?').get(Number(jr.lastInsertRowid)));
  sendUser(u.id, { t: 'rooms' }); broadcastRoom(id, { t: 'msg', m: { ...jm, reacts: [] } }); broadcastRoom(id, { t: 'members', room_id: id });
  audit(req.user.id, 'إضافة عضو لمجموعة', u.nick + ' → ' + id);
  res.json({ ok: true, id: u.id, nick: u.nick });
});
app.post('/api/groups/:id/members/remove', auth, need('groups.manage'), (req, res) => {
  const id = Number(req.params.id), uid = Number(req.body.user_id);
  if (!db.prepare("SELECT 1 x FROM lm_rooms WHERE id=? AND kind='group'").get(id)) return res.status(404).json({ error: 'nf' });
  if (uid === req.user.id) return res.status(422).json({ error: 'self' });
  const u = db.prepare('SELECT nick FROM lm_users WHERE id=?').get(uid);
  db.prepare('DELETE FROM lm_members WHERE room_id=? AND user_id=?').run(id, uid);
  sendUser(uid, { t: 'rooms' }); broadcastRoom(id, { t: 'members', room_id: id });
  audit(req.user.id, 'إزالة عضو من مجموعة', (u ? u.nick : uid) + ' → ' + id);
  res.json({ ok: true });
});
app.post('/api/groups/:id/leave', auth, (req, res) => {
  const id = Number(req.params.id); const g = db.prepare("SELECT created_by FROM lm_rooms WHERE id=? AND kind='group'").get(id);
  if (!g) return res.status(404).json({ error: 'nf' });
  if (g.created_by === req.user.id) return res.status(422).json({ error: 'ownerleave' });
  db.prepare('DELETE FROM lm_members WHERE room_id=? AND user_id=?').run(id, req.user.id); res.json({ ok: true });
});
app.get('/api/groups/:id/members', auth, (req, res) => {
  const id = Number(req.params.id); if (!canAccess(req.user.id, id)) return res.status(404).json({ error: 'nf' });
  res.json(db.prepare('SELECT u.id,u.username,u.nick,u.color,u.role,u.verified FROM lm_members m JOIN lm_users u ON u.id=m.user_id WHERE m.room_id=? AND u.banned=0 ORDER BY m.created_at').all(id));
});
// folders: each user sorts their own rooms into folders; nobody else sees them
app.get('/api/folders', auth, (req, res) => {
  const F = db.prepare('SELECT id,name FROM lm_folders WHERE user_id=? ORDER BY id').all(req.user.id);
  const R = db.prepare('SELECT folder_id,room_id FROM lm_folder_rooms WHERE folder_id IN (SELECT id FROM lm_folders WHERE user_id=?)').all(req.user.id);
  res.json(F.map(f => ({ id: f.id, name: f.name, rooms: R.filter(r => r.folder_id === f.id).map(r => r.room_id) })));
});
app.post('/api/folders', auth, (req, res) => {
  const name = clean(req.body.name, 20);
  if (name.length < 1) return res.status(422).json({ error: 'name' });
  const c = db.prepare('SELECT COUNT(*) c FROM lm_folders WHERE user_id=?').get(req.user.id).c;
  if (c >= 8) return res.status(422).json({ error: 'toomany' });
  const r = db.prepare('INSERT INTO lm_folders (user_id,name) VALUES (?,?)').run(req.user.id, name);
  res.json({ id: Number(r.lastInsertRowid), name, rooms: [] });
});
app.post('/api/folders/:id/toggle', auth, (req, res) => {
  const id = Number(req.params.id), room = Number(req.body.room_id);
  if (!db.prepare('SELECT 1 x FROM lm_folders WHERE id=? AND user_id=?').get(id, req.user.id)) return res.status(404).json({ error: 'nf' });
  if (!db.prepare("SELECT 1 x FROM lm_rooms WHERE id=? AND kind='room'").get(room)) return res.status(404).json({ error: 'nf' });
  const has = db.prepare('SELECT 1 x FROM lm_folder_rooms WHERE folder_id=? AND room_id=?').get(id, room);
  if (has) db.prepare('DELETE FROM lm_folder_rooms WHERE folder_id=? AND room_id=?').run(id, room);
  else db.prepare('INSERT INTO lm_folder_rooms (folder_id,room_id) VALUES (?,?)').run(id, room);
  res.json({ ok: true, on: !has });
});
app.post('/api/folders/:id/delete', auth, (req, res) => {
  const id = Number(req.params.id);
  if (!db.prepare('SELECT 1 x FROM lm_folders WHERE id=? AND user_id=?').get(id, req.user.id)) return res.status(404).json({ error: 'nf' });
  db.prepare('DELETE FROM lm_folder_rooms WHERE folder_id=?').run(id);
  db.prepare('DELETE FROM lm_folders WHERE id=?').run(id);
  res.json({ ok: true });
});
// saved quick replies: private to each user, capped at 20
app.get('/api/quick', auth, (req, res) => {
  res.json(db.prepare('SELECT id,body FROM lm_quick WHERE user_id=? ORDER BY id DESC LIMIT 20').all(req.user.id));
});
app.post('/api/quick', auth, (req, res) => {
  const body = clean(req.body.body, 300);
  if (body.length < 1) return res.status(422).json({ error: 'empty' });
  const c = db.prepare('SELECT COUNT(*) c FROM lm_quick WHERE user_id=?').get(req.user.id).c;
  if (c >= 20) return res.status(422).json({ error: 'toomany' });
  const r = db.prepare('INSERT INTO lm_quick (user_id,body) VALUES (?,?)').run(req.user.id, body);
  res.json({ id: Number(r.lastInsertRowid), body });
});
app.post('/api/quick/:id/delete', auth, (req, res) => {
  db.prepare('DELETE FROM lm_quick WHERE id=? AND user_id=?').run(Number(req.params.id), req.user.id);
  res.json({ ok: true });
});
app.post('/api/dm', auth, (req, res) => {
  const other = Number(req.body.user_id), me = req.user.id;
  const target = db.prepare('SELECT id,dm_policy FROM lm_users WHERE id=? AND banned=0').get(other);
  if (!other || other === me || !target) return res.status(422).json({ error: 'user' });
  if (target.dm_policy === 'nobody') return res.status(403).json({ error: 'closed' });
  const [a, b] = me < other ? [me, other] : [other, me];
  let row = db.prepare('SELECT room_id FROM lm_dm WHERE a=? AND b=?').get(a, b);
  if (!row) { const r = db.prepare("INSERT INTO lm_rooms (name,kind) VALUES ('dm','dm')").run(); const id = Number(r.lastInsertRowid); db.prepare('INSERT INTO lm_dm (room_id,a,b) VALUES (?,?,?)').run(id, a, b); row = { room_id: id }; }
  const o = db.prepare('SELECT id uid,nick name,color FROM lm_users WHERE id=?').get(other);
  res.json({ id: row.room_id, ...o, unread: 0 });
});
const MSG = 'SELECT m.id,m.room_id,m.user_id,m.body,m.img,m.kind,m.reply_to,m.created_at,m.edited_at,m.deleted,u.avatar,u.nick,u.color,u.role,u.msg_count,u.active_days,u.bonus,u.verified,u.cos,r.body rbody,ru.nick rnick FROM lm_msgs m JOIN lm_users u ON u.id=m.user_id LEFT JOIN lm_msgs r ON r.id=m.reply_to LEFT JOIN lm_users ru ON ru.id=r.user_id';
const shape = m => { const t = tierOf(m); const { msg_count, active_days, bonus, ...rest } = m; return { ...rest, cos: parseCos(rest.cos), tier: t.tier, tier_name: t.tier_name, tier_label: t.tier_label, level: t.level }; };
const REACTS = ['👍', '❤️', '😂', '😮', '😢', '🙏'];
function reactsFor(ids) {
  const out = {}; if (!ids.length) return out;
  const rows = db.prepare(`SELECT msg_id,emoji,user_id FROM lm_reacts WHERE msg_id IN (${ids.map(() => '?').join(',')}) ORDER BY created_at`).all(...ids);
  for (const r of rows) { const m = out[r.msg_id] || (out[r.msg_id] = {}); (m[r.emoji] || (m[r.emoji] = [])).push(r.user_id); }
  for (const k of Object.keys(out)) out[k] = Object.entries(out[k]).map(([e, u]) => ({ e, u }));
  return out;
}
app.get('/api/rooms/:id/messages', auth, (req, res) => {
  const id = Number(req.params.id); if (!canAccess(req.user.id, id)) return res.status(404).json({ error: 'room' });
  const before = Number(req.query.before) || 1e12;
  const list = db.prepare(MSG + ' WHERE m.room_id=? AND m.id<? AND m.id NOT IN (SELECT msg_id FROM lm_hidden WHERE user_id=?) ORDER BY m.id DESC LIMIT 50').all(id, before, req.user.id).reverse().map(shape); const rx = reactsFor(list.map(m => m.id)); res.json(list.map(m => ({ ...m, reacts: rx[m.id] || [] })));
});
// search across people, rooms/groups the user can see, and messages they can read
app.get('/api/search', auth, (req, res) => {
  if (limited('sr' + req.user.id, 40, 60000)) return res.status(429).json({ error: 'slow' });
  const q = String(req.query.q || '').trim().slice(0, 60);
  if (q.length < 2) return res.json({ people: [], rooms: [], msgs: [] });
  const like = '%' + q.replace(/[%_]/g, m => '\\' + m) + '%';
  const on = new Set([...clients.values()].map(u => u.id));
  const people = db.prepare(`SELECT ${U_COLS} FROM lm_users WHERE banned=0 AND (nick LIKE ? ESCAPE '\\' OR username LIKE ? ESCAPE '\\') ORDER BY nick LIMIT 10`).all(like, like)
    .map(u => ({ ...pub(u), username: u.username, online: u.hide_online ? false : on.has(u.id) }));
  const myRooms = db.prepare("SELECT id,name,kind FROM lm_rooms WHERE kind='room' OR (kind='group' AND id IN (SELECT room_id FROM lm_members WHERE user_id=?))").all(req.user.id);
  const rooms = myRooms.filter(r => r.name.toLowerCase().includes(q.toLowerCase())).slice(0, 10).map(r => ({ id: r.id, name: r.name, group: r.kind === 'group' }));
  const ids = myRooms.map(r => r.id);
  let msgs = [];
  if (ids.length) {
    msgs = db.prepare(`SELECT m.id,m.room_id,m.body,m.created_at,u.nick,r.name room FROM lm_msgs m JOIN lm_users u ON u.id=m.user_id JOIN lm_rooms r ON r.id=m.room_id
      WHERE m.room_id IN (${ids.map(() => '?').join(',')}) AND m.deleted=0 AND m.body LIKE ? ESCAPE '\\'
      AND m.id NOT IN (SELECT msg_id FROM lm_hidden WHERE user_id=?) ORDER BY m.id DESC LIMIT 20`).all(...ids, like, req.user.id)
      .map(m => ({ id: m.id, room_id: m.room_id, room: m.room, nick: m.nick, created_at: m.created_at, body: m.body.slice(0, 160) }));
  }
  res.json({ people, rooms, msgs });
});
app.post('/api/rooms/:id/read', auth, (req, res) => {
  const id = Number(req.params.id); if (!canAccess(req.user.id, id)) return res.status(404).json({ error: 'room' });
  const last = db.prepare('SELECT COALESCE(MAX(id),0) m FROM lm_msgs WHERE room_id=?').get(id).m;
  db.prepare('INSERT INTO lm_reads (user_id,room_id,last_id) VALUES (?,?,?) ON CONFLICT(user_id,room_id) DO UPDATE SET last_id=excluded.last_id').run(req.user.id, id, last); res.json({ ok: true });
});
app.post('/api/rooms/:id/messages', auth, (req, res) => {
  if (limited('ms' + req.user.id, 40, 60000)) return res.status(429).json({ error: 'slow' });
  const rid = Number(req.params.id); if (!canAccess(req.user.id, rid)) return res.status(404).json({ error: 'room' });
  if (req.body.img && db.prepare("SELECT kind FROM lm_rooms WHERE id=?").get(rid).kind === 'room') return res.status(403).json({ error: 'noimg' });
  if (Number(db.prepare('SELECT muted_until m FROM lm_users WHERE id=?').get(req.user.id).m) > Date.now()) return res.status(403).json({ error: 'muted' });
  const body = String(req.body.body || '').replace(/\r/g, '').trim().slice(0, 1000);
  let img = req.body.img ? String(req.body.img) : null;
  if (img && (!/^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(img) || img.length > 300000)) return res.status(422).json({ error: 'img' });
  if (img && limited('im' + req.user.id, 10, 600000)) return res.status(429).json({ error: 'slow' });
  if (!body && !img) return res.status(422).json({ error: 'empty' });
  let reply = Number(req.body.reply_to) || null;
  if (reply && !db.prepare('SELECT 1 x FROM lm_msgs WHERE id=? AND room_id=?').get(reply, rid)) reply = null;
  const r = db.prepare('INSERT INTO lm_msgs (room_id,user_id,body,img,reply_to) VALUES (?,?,?,?,?)').run(rid, req.user.id, body, img, reply);
  db.prepare('UPDATE lm_users SET msg_count=msg_count+1 WHERE id=?').run(req.user.id); touchDay(req.user);
  coinForMessage(req.user.id, db.prepare('SELECT kind FROM lm_rooms WHERE id=?').get(rid).kind);
  const m = { ...shape(db.prepare(MSG + ' WHERE m.id=?').get(Number(r.lastInsertRowid))), reacts: [] };
  broadcastRoom(rid, { t: 'msg', m }); res.json(m);
});
// edit your own message at any time
// privacy: hide online status, choose who may start a DM
function rewardsState(uid) {
  const u = db.prepare(`SELECT ${U_COLS} FROM lm_users WHERE id=?`).get(uid);
  const t = tierOf(u), idx = tierIdx(u), prog = progressOf(uid), owned = ownedSet(uid), cos = parseCos(u.cos);
  const reached = tr => idx >= tr - 1;
  const chal = CHAL.map(c => ({
    tier: c.tier, tier_name: TIERS[c.tier - 1].name,
    items: ['ch1', 'ch2'].map(src => {
      const g = c[src], p = prog[g.kind], key = 'b' + c.tier + (src === 'ch1' ? 'c1' : 'c2');
      return { key, src, kind: g.kind, label: g.label, goal: g.goal, progress: Math.min(p, g.goal), done: p >= g.goal, opened: owned.has(key), locked: !reached(c.tier) };
    }),
  }));
  const box = (it) => { const c = CHAL[it.tier - 1], g = it.src === 'rank' ? null : c[it.src]; return { key: it.key, tier: it.tier, tier_name: TIERS[it.tier - 1].name, name: it.name, kind: it.kind, src: it.src, owned: owned.has(it.key), ready: !owned.has(it.key) && reached(it.tier) && (it.src === 'rank' || prog[g.kind] >= g.goal) }; };
  return {
    coins: coinsOf(uid), tier: t.tier, tier_name: t.tier_name, level: t.level, cos,
    boxes: BOXITEMS.map(box),
    challenges: chal,
    shop: SHOP.map(it => ({ key: it.key, tier: it.tier, tier_name: TIERS[it.tier - 1].name, name: it.name, kind: it.kind, value: it.value, price: it.price, owned: owned.has(it.key), locked: !reached(it.tier), equipped: cos[it.kind] === it.value })),
    kinds: KINDNAME,
  };
}
app.get('/api/rewards', auth, (req, res) => res.json(rewardsState(req.user.id)));
app.post('/api/rewards/open', auth, (req, res) => {
  const it = BOXITEMS.find(x => x.key === String(req.body.key || '')); if (!it) return res.status(404).json({ error: 'nf' });
  const u = db.prepare(`SELECT ${U_COLS} FROM lm_users WHERE id=?`).get(req.user.id), idx = tierIdx(u);
  if (idx < it.tier - 1) return res.status(403).json({ error: 'tier' });
  if (ownedSet(u.id).has(it.key)) return res.status(409).json({ error: 'owned' });
  if (it.src !== 'rank') { const c = CHAL[it.tier - 1][it.src], p = progressOf(u.id)[c.kind]; if (p < c.goal) return res.status(403).json({ error: 'goal' }); }
  db.prepare('INSERT INTO lm_rewards (user_id,key) VALUES (?,?)').run(u.id, it.key);
  if (it.src !== 'rank') { const c = CHAL[it.tier - 1][it.src]; if (!db.prepare('SELECT 1 x FROM lm_coins WHERE user_id=? AND reason=?').get(u.id, 'تحدي ' + c.label)) coinAdd(u.id, 100, 'تحدي ' + c.label); }
  res.json({ ok: true, item: { key: it.key, kind: it.kind, value: it.value, name: it.name }, coins: coinsOf(u.id) });
});
// المتجر: one sheet, categories, one featured item a day, everything paid in coins only
const STORE_CATS = [
  { key: 'frame', name: 'إطارات' }, { key: 'name', name: 'ألوان الأسماء' }, { key: 'deco', name: 'زخارف الأسماء' },
  { key: 'stickers', name: 'الملصقات' }, { key: 'gift', name: 'الهدايا' },
  { key: 'boost', name: 'تعزيزات' }, { key: 'theme', name: 'ثيمات' }
];
const GIFT_PACKS = [{ key: 'g10', amount: 10 }, { key: 'g50', amount: 50 }, { key: 'g100', amount: 100 }, { key: 'g500', amount: 500 }];
const dayNo = () => { const d = new Date(); return d.getUTCFullYear() * 372 + d.getUTCMonth() * 31 + d.getUTCDate(); };
const featuredOf = () => SHOP[dayNo() % SHOP.length];
const priceOf = it => it.key === featuredOf().key ? Math.ceil(it.price * 0.8) : it.price;
const BOOST_MS = 24 * 3600 * 1000;
app.get('/api/store', auth, (req, res) => {
  const u = db.prepare(`SELECT ${U_COLS} FROM lm_users WHERE id=?`).get(req.user.id);
  const owned = ownedSet(u.id), cos = parseCos(u.cos), f = featuredOf(), free = can(req.user, 'shop.free');
  const cats = STORE_CATS.map(c => {
    let items;
    if (c.key === 'gift') items = GIFT_PACKS.map(g => ({ key: g.key, name: 'هدية ' + g.amount + ' عملة', price: g.amount, kind: 'gift', gift: g.amount, owned: false, equipped: false, locked: false }));
    else items = SHOP.filter(x => x.kind === c.key).map(x => ({ key: x.key, name: x.name, price: priceOf(x), full: priceOf(x), kind: x.kind, value: x.value, owned: owned.has(x.key), equipped: cos[x.kind] === x.value, locked: !free && tierIdx(u) < x.tier - 1, tier_name: TIERS[x.tier - 1].name }));
    return { key: c.key, name: c.name, items };
  });
  res.json({
    coins: coinsOf(u.id), unlimited: free, tier_name: TIERS[tierIdx(u)].name,
    featured: { key: f.key, name: f.name, price: priceOf(f), full: f.price, kind: f.kind, owned: owned.has(f.key), locked: !free && tierIdx(u) < f.tier - 1, tier_name: TIERS[f.tier - 1].name },
    cats
  });
});
app.post('/api/shop/buy', auth, async (req, res) => {
  const it = SHOP.find(x => x.key === String(req.body.key || '')); if (!it) return res.status(404).json({ error: 'nf' });
  const u = db.prepare(`SELECT ${U_COLS} FROM lm_users WHERE id=?`).get(req.user.id);
  if (it.kind === 'gift') return res.status(422).json({ error: 'gift' }); // coin gifts go through /api/coins/gift
  const free = can(req.user, 'shop.free'); // staff buy anything free, whatever their rank
  if (!free && tierIdx(u) < it.tier - 1) return res.status(403).json({ error: 'tier' });
  const price = free ? 0 : priceOf(it);
  if (it.kind !== 'boost' && ownedSet(u.id).has(it.key)) return res.status(409).json({ error: 'owned' });
  const bal = coinsOf(u.id); if (bal < price) return res.status(402).json({ error: 'coins' });
  let boost = null;
  if (it.kind === 'boost') {
    const until = Date.now() + BOOST_MS;
    if (it.value === 'post') {
      const p = db.prepare('SELECT id FROM lm_posts WHERE user_id=? AND deleted=0 ORDER BY id DESC LIMIT 1').get(u.id);
      if (!p) return res.status(422).json({ error: 'nopost' });
      db.prepare('UPDATE lm_posts SET boost_until=? WHERE id=?').run(until, p.id); boost = { kind: 'post', id: p.id, until };
    } else {
      const r = db.prepare("SELECT r.id FROM lm_rooms r JOIN lm_members m ON m.room_id=r.id WHERE r.kind='group' AND r.created_by=? AND m.user_id=? ORDER BY r.id LIMIT 1").get(u.id, u.id);
      if (!r) return res.status(422).json({ error: 'nogroup' });
      db.prepare('UPDATE lm_rooms SET boost_until=? WHERE id=?').run(until, r.id); boost = { kind: 'group', id: r.id, until };
    }
    broadcast({ t: 'users' });
  } else {
    db.prepare('INSERT INTO lm_rewards (user_id,key) VALUES (?,?)').run(u.id, it.key);
  }
  if (free) { coinAdd(u.id, 0, 'رصيد إداري: ' + it.name); audit(req.user.id, 'شراء إداري', it.name + ' (رصيد إداري)'); }
  else if (price > 0) coinAdd(u.id, -price, 'شراء ' + it.name);
  await db.syncNow();
  res.json({ ok: true, coins: coinsOf(u.id), boost, free });
});
app.post('/api/cosmetics', auth, async (req, res) => {
  const key = String(req.body.key || ''), clear = String(req.body.clear || '');
  const cos = parseCos(db.prepare('SELECT cos FROM lm_users WHERE id=?').get(req.user.id).cos);
  if (clear) { if (!KINDNAME[clear]) return res.status(422).json({ error: 'kind' }); delete cos[clear]; }
  else {
    const it = BOXITEMS.find(x => x.key === key) || SHOP.find(x => x.key === key); if (!it) return res.status(404).json({ error: 'nf' });
    if (!ownedSet(req.user.id).has(key)) return res.status(403).json({ error: 'owned' });
    cos[it.kind] = it.value;
  }
  db.prepare('UPDATE lm_users SET cos=? WHERE id=?').run(JSON.stringify(cos), req.user.id);
  await db.syncNow();
  res.json({ ok: true, cos });
});
app.get('/api/coins', auth, (req, res) => {
  const rows = db.prepare('SELECT delta,reason,created_at FROM lm_coins WHERE user_id=? ORDER BY id DESC LIMIT 60').all(req.user.id);
  res.json({ balance: coinsOf(req.user.id), rows });
});
app.post('/api/coins/gift', auth, async (req, res) => {
  const to = Number(req.body.user_id), amount = Math.trunc(Number(req.body.amount));
  if (!Number.isFinite(amount) || amount < 10 || amount > 500) return res.status(422).json({ error: 'amount' });
  if (to === req.user.id) return res.status(422).json({ error: 'self' });
  if (!db.prepare('SELECT 1 x FROM lm_users WHERE id=? AND banned=0').get(to)) return res.status(404).json({ error: 'nf' });
  if (coinsOf(req.user.id) < amount) return res.status(402).json({ error: 'coins' });
  const sent = db.prepare("SELECT COALESCE(SUM(-delta),0) s FROM lm_coins WHERE user_id=? AND delta<0 AND reason LIKE 'هدية%' AND date(created_at)=date('now')").get(req.user.id).s;
  if (sent + amount > 500) return res.status(429).json({ error: 'cap' });
  const me = db.prepare('SELECT nick FROM lm_users WHERE id=?').get(req.user.id), them = db.prepare('SELECT nick FROM lm_users WHERE id=?').get(to);
  coinAdd(req.user.id, -amount, 'هدية لـ ' + them.nick); coinAdd(to, amount, 'هدية من ' + me.nick);
  await db.syncNow();
  res.json({ ok: true, coins: coinsOf(req.user.id) });
});
// ---------- achievements: earned by behaviour only, never bought, never a permission ----------
const ACH = [
  { key: 'week', name: 'صديق الأسبوع', glyph: '🤝', desc: '150 رسالة في آخر 7 أيام', kind: 'msgs7', goal: 150 },
  { key: 'amb', name: 'سفير WAVIO', glyph: '🛡', desc: '3 أعضاء ضفتهم لمجموعاتك وفضلوا نشطين', kind: 'amb', goal: 3 },
  { key: 'maker', name: 'صانع محتوى متميز', glyph: '✍', desc: '3 منشورات عليها تفاعل', kind: 'posts', goal: 3 },
  { key: 'tech', name: 'خبير التقنية', glyph: '⚙', desc: '100 تفاعل على رسايلك', kind: 'reacts', goal: 100 },
  { key: 'helper', name: 'المساعد الذهبي', glyph: '💬', desc: '50 رد على رسايل الناس', kind: 'replies', goal: 50 },
  { key: 'champ', name: 'بطل المسابقات', glyph: '🏆', desc: '5 تحديات رتبة خلصتها', kind: 'chal', goal: 5 },
  { key: 'comm', name: 'صاحب المجتمع المميز', glyph: '👥', desc: 'مجموعة فيها 3 أعضاء و100 رسالة', kind: 'group', goal: 1 },
  { key: 'old', name: 'العضو القديم', glyph: '🗓', desc: '90 يوم من يوم ما انضميت', kind: 'age', goal: 90 },
  { key: 'giver', name: 'المتبرع بالوقت', glyph: '⏳', desc: '30 يوم نشاط', kind: 'days', goal: 30 },
  { key: 'legend', name: 'أسطورة WAVIO', glyph: '👑', desc: 'رتبة أسطوري + 5 أوسمة تانية', kind: 'allround', goal: 1 },
];
function achMetrics(uid) {
  const u = db.prepare(`SELECT ${U_COLS},created_at FROM lm_users WHERE id=?`).get(uid);
  const one = (sql, ...a) => db.prepare(sql).get(...a).n;
  const week = db.prepare("SELECT COUNT(*) n FROM lm_msgs WHERE user_id=? AND deleted=0 AND created_at >= datetime('now','-7 days')").get(uid).n;
  const amb = db.prepare("SELECT COUNT(DISTINCT m.user_id) n FROM lm_members m JOIN lm_rooms r ON r.id=m.room_id JOIN lm_users x ON x.id=m.user_id WHERE r.created_by=? AND r.kind='group' AND m.user_id<>? AND x.active_days>=2").get(uid, uid).n;
  const posts = db.prepare("SELECT COUNT(*) n FROM lm_posts p WHERE p.user_id=? AND p.deleted=0 AND ((SELECT COUNT(*) FROM lm_post_likes l WHERE l.post_id=p.id)+(SELECT COUNT(*) FROM lm_post_comments c WHERE c.post_id=p.id))>=3").get(uid).n;
  const reacts = db.prepare("SELECT COUNT(*) n FROM lm_reacts r JOIN lm_msgs m ON m.id=r.msg_id WHERE m.user_id=? AND r.user_id<>?").get(uid, uid).n;
  const replies = db.prepare("SELECT COUNT(*) n FROM lm_msgs WHERE user_id=? AND reply_to IS NOT NULL AND deleted=0").get(uid).n;
  const chal = db.prepare("SELECT COUNT(*) n FROM lm_rewards WHERE user_id=? AND (key LIKE 'b_c1' OR key LIKE 'b_c2')").get(uid).n;
  const group = db.prepare("SELECT COUNT(*) n FROM lm_rooms r WHERE r.created_by=? AND r.kind='group' AND (SELECT COUNT(*) FROM lm_members m WHERE m.room_id=r.id)>=3 AND (SELECT COUNT(*) FROM lm_msgs s WHERE s.room_id=r.id AND s.deleted=0)>=100").get(uid).n;
  const age = Math.floor((Date.now() - Date.parse(String(u.created_at).replace(' ', 'T') + 'Z')) / 86400000);
  const days = u.active_days || 0;
  return { msgs7: week, amb, posts, reacts, replies, chal, group, age, days, legendTier: tierIdx(u) === 6 ? 1 : 0 };
}
function achState(uid) {
  const m = achMetrics(uid), owned = new Set(db.prepare('SELECT key AS k FROM lm_badges WHERE user_id=?').all(uid).map(r => r.k));
  const others = [...owned].filter(k => k !== 'legend').length;
  const rows = ACH.map(a => {
    let p = m[a.kind] !== undefined ? m[a.kind] : 0;
    if (a.kind === 'allround') p = (m.legendTier && others >= 5) ? 1 : 0;
    const hit = p >= a.goal;
    if (hit && !owned.has(a.key)) { db.prepare('INSERT OR IGNORE INTO lm_badges (user_id,key) VALUES (?,?)').run(uid, a.key); owned.add(a.key); }
    return { key: a.key, name: a.name, glyph: a.glyph, desc: a.desc, goal: a.goal, progress: Math.min(p, a.goal), earned: owned.has(a.key) };
  });
  return { list: rows, equipped: (parseCos(db.prepare('SELECT cos FROM lm_users WHERE id=?').get(uid).cos).ach) || null };
}
app.get('/api/achievements', auth, (req, res) => res.json(achState(req.user.id)));
app.post('/api/achievements/equip', auth, (req, res) => {
  const key = String(req.body.key || '');
  achState(req.user.id); // record anything already earned before checking ownership
  const cos = parseCos(db.prepare('SELECT cos FROM lm_users WHERE id=?').get(req.user.id).cos);
  if (!key) delete cos.ach;
  else {
    if (!db.prepare('SELECT 1 x FROM lm_badges WHERE user_id=? AND key=?').get(req.user.id, key)) return res.status(403).json({ error: 'owned' });
    cos.ach = key;
  }
  db.prepare('UPDATE lm_users SET cos=? WHERE id=?').run(JSON.stringify(cos), req.user.id);
  res.json({ ok: true, cos });
});
// ---------- the feed: posts, likes, comments. its own section, nothing added to the chat screen ----------
const POSTQ = `SELECT p.id,p.body,p.img,p.created_at,p.user_id,u.nick,u.color,u.role,u.msg_count,u.active_days,u.bonus,u.verified,u.cos,
  (SELECT COUNT(*) FROM lm_post_likes l WHERE l.post_id=p.id) likes,
  (SELECT COUNT(*) FROM lm_post_comments c WHERE c.post_id=p.id) comments,
  EXISTS(SELECT 1 FROM lm_post_likes l WHERE l.post_id=p.id AND l.user_id=?) mine
  FROM lm_posts p JOIN lm_users u ON u.id=p.user_id WHERE p.deleted=0`;
function postShape(r, uid) {
  const t = tierOf(r);
  const cs = db.prepare('SELECT c.id,c.body,c.created_at,u.nick,u.color,u.role,u.msg_count,u.active_days,u.bonus,u.verified,u.cos FROM lm_post_comments c JOIN lm_users u ON u.id=c.user_id WHERE c.post_id=? ORDER BY c.id DESC LIMIT 3').all(r.id).reverse()
    .map(c => { const ct = tierOf(c); return { id: c.id, body: c.body, created_at: c.created_at, nick: c.nick, color: c.color, role: c.role, verified: !!c.verified, cos: parseCos(c.cos), tier: ct.tier, tier_name: ct.tier_name, level: ct.level }; });
  return { id: r.id, body: r.body, img: r.img, created_at: r.created_at, user_id: r.user_id, nick: r.nick, color: r.color, role: r.role, verified: !!r.verified, cos: parseCos(r.cos), tier: t.tier, tier_name: t.tier_name, level: t.level, likes: r.likes, comments: r.comments, mine: !!r.mine, last: cs };
}
app.get('/api/posts', auth, (req, res) => {
  const before = Number(req.query.before) || 0;
  const rows = db.prepare(POSTQ + (before ? ' AND p.id<?' : '') + ' ORDER BY (p.boost_until > CAST(strftime(\'%s\',\'now\') AS INTEGER)*1000) DESC, p.id DESC LIMIT 20').all(req.user.id, ...(before ? [before] : []));
  res.json(rows.map(r => postShape(r, req.user.id)));
});
app.post('/api/posts', auth, (req, res) => {
  if (limited('po' + req.user.id, 10, 300000)) return res.status(429).json({ error: 'slow' });
  const body = String(req.body.body || '').replace(/\r/g, '').trim().slice(0, 1000);
  const img = req.body.img ? String(req.body.img) : null;
  if (img && (!/^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(img) || img.length > 300000)) return res.status(422).json({ error: 'img' });
  if (!body && !img) return res.status(422).json({ error: 'empty' });
  const r = db.prepare('INSERT INTO lm_posts (user_id,body,img) VALUES (?,?,?)').run(req.user.id, body, img);
  const row = db.prepare(POSTQ + ' AND p.id=?').get(req.user.id, Number(r.lastInsertRowid));
  res.json(postShape(row, req.user.id));
});
app.delete('/api/posts/:id', auth, (req, res) => {
  const id = Number(req.params.id), p = db.prepare('SELECT user_id FROM lm_posts WHERE id=? AND deleted=0').get(id);
  if (!p) return res.status(404).json({ error: 'nf' });
  if (p.user_id !== req.user.id && !can(req.user, 'msgs.delete')) return res.status(403).json({ error: 'owner' });
  db.prepare('UPDATE lm_posts SET deleted=1 WHERE id=?').run(id); res.json({ ok: true });
});
app.post('/api/posts/:id/like', auth, (req, res) => {
  const id = Number(req.params.id);
  if (!db.prepare('SELECT 1 x FROM lm_posts WHERE id=? AND deleted=0').get(id)) return res.status(404).json({ error: 'nf' });
  const has = db.prepare('SELECT 1 x FROM lm_post_likes WHERE post_id=? AND user_id=?').get(id, req.user.id);
  if (has) db.prepare('DELETE FROM lm_post_likes WHERE post_id=? AND user_id=?').run(id, req.user.id);
  else db.prepare('INSERT INTO lm_post_likes (post_id,user_id) VALUES (?,?)').run(id, req.user.id);
  const n = db.prepare('SELECT COUNT(*) n FROM lm_post_likes WHERE post_id=?').get(id).n;
  res.json({ ok: true, likes: n, mine: !has });
});
app.post('/api/posts/:id/comments', auth, (req, res) => {
  const id = Number(req.params.id), body = String(req.body.body || '').replace(/\r/g, '').trim().slice(0, 300);
  if (!db.prepare('SELECT 1 x FROM lm_posts WHERE id=? AND deleted=0').get(id)) return res.status(404).json({ error: 'nf' });
  if (!body) return res.status(422).json({ error: 'empty' });
  if (limited('pc' + req.user.id, 30, 300000)) return res.status(429).json({ error: 'slow' });
  db.prepare('INSERT INTO lm_post_comments (post_id,user_id,body) VALUES (?,?,?)').run(id, req.user.id, body);
  const row = db.prepare(POSTQ + ' AND p.id=?').get(req.user.id, id);
  res.json(postShape(row, req.user.id));
});
app.post('/api/privacy', auth, (req, res) => {
  const hide = req.body.hide_online ? 1 : 0;
  const pol = req.body.dm_policy === 'nobody' ? 'nobody' : 'all';
  db.prepare('UPDATE lm_users SET hide_online=?, dm_policy=? WHERE id=?').run(hide, pol, req.user.id);
  res.json({ hide_online: !!hide, dm_policy: pol });
});
app.post('/api/messages/:id/edit', auth, (req, res) => {
  if (limited('ed' + req.user.id, 30, 60000)) return res.status(429).json({ error: 'slow' });
  const m = db.prepare('SELECT * FROM lm_msgs WHERE id=?').get(Number(req.params.id));
  if (!m || m.deleted || m.user_id !== req.user.id) return res.status(404).json({ error: 'nf' });
  const body = String(req.body.body || '').replace(/\r/g, '').trim().slice(0, 1000);
  if (!body) return res.status(422).json({ error: 'empty' });
  db.prepare("UPDATE lm_msgs SET body=?, edited_at=datetime('now') WHERE id=?").run(body, m.id);
  const row = shape(db.prepare(MSG + ' WHERE m.id=?').get(m.id));
  broadcastRoom(m.room_id, { t: 'edit', room_id: m.room_id, id: m.id, body, edited_at: row.edited_at });
  res.json(row);
});
// delete your own message for everyone at any time (tombstone), or hide it just for you
app.delete('/api/messages/:id', auth, (req, res) => {
  const m = db.prepare('SELECT * FROM lm_msgs WHERE id=?').get(Number(req.params.id));
  if (!m || !canAccess(req.user.id, m.room_id)) return res.status(404).json({ error: 'nf' });
  if (m.user_id !== req.user.id) {
    if (!can(req.user, 'msgs.delete')) return res.status(404).json({ error: 'nf' });
    audit(req.user.id, 'حذف رسالة', 'رقم ' + m.id + ' في الغرفة ' + m.room_id);
    db.prepare('UPDATE lm_rooms SET pinned=NULL WHERE pinned=?').run(m.id); db.prepare('DELETE FROM lm_reacts WHERE msg_id=?').run(m.id); db.prepare('DELETE FROM lm_msgs WHERE id=?').run(m.id);
    broadcastRoom(m.room_id, { t: 'del', id: m.id, room_id: m.room_id }); return res.json({ ok: true });
  }
  db.prepare("UPDATE lm_msgs SET deleted=1,body='',img=NULL,edited_at=NULL WHERE id=?").run(m.id);
  db.prepare('DELETE FROM lm_reacts WHERE msg_id=?').run(m.id);
  db.prepare('UPDATE lm_rooms SET pinned=NULL WHERE pinned=?').run(m.id);
  broadcastRoom(m.room_id, { t: 'del', id: m.id, room_id: m.room_id, soft: true }); res.json({ ok: true, soft: true });
});
app.post('/api/messages/:id/hide', auth, (req, res) => {
  const m = db.prepare('SELECT id,room_id FROM lm_msgs WHERE id=?').get(Number(req.params.id));
  if (!m || !canAccess(req.user.id, m.room_id)) return res.status(404).json({ error: 'nf' });
  db.prepare('INSERT OR IGNORE INTO lm_hidden (msg_id,user_id) VALUES (?,?)').run(m.id, req.user.id);
  res.json({ ok: true });
});
app.post('/api/messages/:id/react', auth, (req, res) => {
  if (limited('rx' + req.user.id, 90, 60000)) return res.status(429).json({ error: 'slow' });
  const e = String(req.body.emoji || ''); if (!REACTS.includes(e)) return res.status(422).json({ error: 'emoji' });
  const m = db.prepare('SELECT id,room_id FROM lm_msgs WHERE id=?').get(Number(req.params.id));
  if (!m || !canAccess(req.user.id, m.room_id)) return res.status(404).json({ error: 'nf' });
  const cur = db.prepare('SELECT emoji FROM lm_reacts WHERE msg_id=? AND user_id=?').get(m.id, req.user.id);
  if (cur && cur.emoji === e) db.prepare('DELETE FROM lm_reacts WHERE msg_id=? AND user_id=?').run(m.id, req.user.id);
  else db.prepare('INSERT INTO lm_reacts (msg_id,user_id,emoji) VALUES (?,?,?) ON CONFLICT(msg_id,user_id) DO UPDATE SET emoji=excluded.emoji, created_at=datetime(\'now\')').run(m.id, req.user.id, e);
  const reacts = reactsFor([m.id])[m.id] || [];
  broadcastRoom(m.room_id, { t: 'react', room_id: m.room_id, msg_id: m.id, reacts }); res.json({ ok: true, reacts });
});
app.post('/api/messages/:id/report', auth, (req, res) => {
  if (limited('rp' + req.user.id, 10, 3600000)) return res.status(429).json({ error: 'slow' });
  const m = db.prepare('SELECT * FROM lm_msgs WHERE id=?').get(Number(req.params.id));
  if (!m || !canAccess(req.user.id, m.room_id) || m.user_id === req.user.id) return res.status(404).json({ error: 'nf' });
  db.prepare('INSERT INTO lm_reports (msg_id,reporter,reason,body,author) VALUES (?,?,?,?,?)').run(m.id, req.user.id, clean(req.body.reason, 200), m.img ? '[صورة] ' + m.body : m.body, m.user_id);
  res.json({ ok: true });
});
// owner tools
app.get('/api/reports', auth, need('reports.view'), (req, res) => res.json(db.prepare("SELECT r.id,r.msg_id,r.reason,r.body,r.created_at,a.id author_id,a.nick author,a.banned,b.nick reporter FROM lm_reports r JOIN lm_users a ON a.id=r.author JOIN lm_users b ON b.id=r.reporter WHERE r.status='open' ORDER BY r.id DESC LIMIT 50").all()));
app.post('/api/reports/:id/resolve', auth, need('reports.resolve'), (req, res) => { db.prepare("UPDATE lm_reports SET status='closed' WHERE id=?").run(Number(req.params.id)); audit(req.user.id, 'إغلاق بلاغ', 'رقم ' + Number(req.params.id)); res.json({ ok: true }); });
app.post('/api/users/:id/ban', auth, need('users.ban'), (req, res) => {
  const id = Number(req.params.id); if (id === req.user.id) return res.status(422).json({ error: 'self' });
  const ban = req.body.ban ? 1 : 0; audit(req.user.id, ban ? 'حظر عضو' : 'فك حظر', 'عضو ' + id); db.prepare('UPDATE lm_users SET banned=? WHERE id=?').run(ban, id);
  if (ban) { db.prepare('DELETE FROM lm_sessions WHERE user_id=?').run(id); for (const [r, u] of clients) if (u.id === id) { r.end(); clients.delete(r); } }
  broadcast({ t: 'users' }); res.json({ ok: true });
});

app.get('/api/admin/users', auth, need('users.view'), (req, res) => res.json(db.prepare(`SELECT ${U_COLS},username FROM lm_users ORDER BY id`).all().map(u => ({ ...pub(u), username: u.username, banned: u.banned, bonus: u.bonus, role_name: ROLE_NAME[roleOf(u)] }))));
app.post('/api/admin/users/:id', auth, need('users.view'), (req, res) => {
  const id = Number(req.params.id), t = db.prepare('SELECT id FROM lm_users WHERE id=?').get(id); if (!t) return res.status(404).json({ error: 'nf' });
  if (req.body.bonus !== undefined) { if (!can(req.user, 'users.bonus')) return res.status(403).json({ error: 'owner' }); const b = Math.max(-100000, Math.min(100000, Math.trunc(Number(req.body.bonus)))); if (!Number.isFinite(b)) return res.status(422).json({ error: 'bonus' }); db.prepare('UPDATE lm_users SET bonus=? WHERE id=?').run(b, id); }
  if (req.body.role !== undefined) { if (!can(req.user, 'roles.grant')) return res.status(403).json({ error: 'owner' }); if (id === req.user.id) return res.status(422).json({ error: 'self' }); if (!Object.keys(ROLES).includes(req.body.role)) return res.status(422).json({ error: 'role' }); db.prepare('UPDATE lm_users SET role=? WHERE id=?').run(req.body.role, id); }
  if (req.body.verified !== undefined) { if (!can(req.user, 'users.verify')) return res.status(403).json({ error: 'owner' }); db.prepare('UPDATE lm_users SET verified=? WHERE id=?').run(req.body.verified ? 1 : 0, id); audit(req.user.id, req.body.verified ? 'منح التوثيق' : 'سحب التوثيق', 'عضو ' + id); }
  if (req.body.mute !== undefined) {
    if (!can(req.user, 'users.mute')) return res.status(403).json({ error: 'owner' });
    const tr = db.prepare('SELECT role FROM lm_users WHERE id=?').get(id).role;
    if (id === req.user.id || ROLES[tr] > ROLES[roleOf(req.user)]) return res.status(422).json({ error: 'self' });
    const mins = Math.max(0, Math.min(60 * 24 * 30, Math.trunc(Number(req.body.mute)) || 0));
    db.prepare('UPDATE lm_users SET muted_until=? WHERE id=?').run(mins ? Date.now() + mins * 60000 : 0, id); audit(req.user.id, mins ? 'كتم عضو' : 'فك الكتم', 'عضو ' + id + (mins ? ' لمدة ' + mins + ' دقيقة' : ''));
  }
  if (req.body.bonus !== undefined) audit(req.user.id, 'تعديل نقاط', 'عضو ' + id + ' إلى ' + req.body.bonus);
  if (req.body.role !== undefined) audit(req.user.id, 'تغيير صلاحية', 'عضو ' + id + ' إلى ' + req.body.role);
  broadcast({ t: 'users' }); res.json({ ok: true });
});
// grant coins to a member: admin only, always audited, and the member hears about it
app.post('/api/admin/grant', auth, need('gifts.grant'), async (req, res) => {
  const id = Number(req.body.user_id), t = db.prepare('SELECT id,nick FROM lm_users WHERE id=?').get(id);
  if (!t) return res.status(404).json({ error: 'nf' });
  const amount = Math.trunc(Number(req.body.coins));
  if (!Number.isFinite(amount) || amount < 1 || amount > 100000) return res.status(422).json({ error: 'coins' });
  coinAdd(id, amount, 'منحة من الإدارة');
  audit(req.user.id, 'منحة عملات', amount + ' عملة → ' + t.nick);
  sendUser(id, { t: 'notify', text: 'أهداك الإدارة: ' + amount + ' عملة' });
  await db.syncNow();
  res.json({ ok: true, granted: amount + ' عملة' });
});
// more admin tools. Private 1:1 chats are never read: only counts of public-room messages are shown.
app.get('/api/admin/stats', auth, need('stats.view'), (req, res) => {
  const c = (q, ...a) => Number(db.prepare(q).get(...a).c);
  res.json({
    members: c('SELECT COUNT(*) c FROM lm_users'), banned: c('SELECT COUNT(*) c FROM lm_users WHERE banned=1'),
    activeToday: c('SELECT COUNT(*) c FROM lm_users WHERE last_day=?', today()), online: new Set([...clients.values()].map(u => u.id)).size,
    msgsTotal: c("SELECT COUNT(*) c FROM lm_msgs m JOIN lm_rooms r ON r.id=m.room_id WHERE r.kind='room'"),
    msgsToday: c("SELECT COUNT(*) c FROM lm_msgs m JOIN lm_rooms r ON r.id=m.room_id WHERE r.kind='room' AND date(m.created_at)=date('now')"),
    rooms: c("SELECT COUNT(*) c FROM lm_rooms WHERE kind='room'"), openReports: c("SELECT COUNT(*) c FROM lm_reports WHERE status='open'"),
    invite: inviteCode(), closed: getSet('closed') === '1', announcement: getSet('ann_text') || '',
  });
});
app.get('/api/admin/audit', auth, need('audit.view'), (req, res) => res.json(db.prepare('SELECT a.action,a.detail,a.created_at,u.nick FROM lm_audit a LEFT JOIN lm_users u ON u.id=a.admin ORDER BY a.id DESC LIMIT 60').all()));
app.get('/api/admin/export.csv', auth, owner, (req, res) => {
  const q = v => '"' + String(v).replace(/"/g, '""') + '"';
  const rows = db.prepare(`SELECT ${U_COLS},created_at FROM lm_users ORDER BY id`).all().map(u => { const t = tierOf(u); return [u.id, u.username, u.nick, u.role, u.banned ? 'banned' : 'active', t.score, t.tier_name, u.msg_count, u.active_days, u.created_at].map(q).join(','); });
  audit(req.user.id, 'تصدير الأعضاء', rows.length + ' عضو');
  res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="wavio-members.csv"' });
  res.send('\ufeffid,username,nick,role,status,points,tier,messages,active_days,joined\n' + rows.join('\n') + '\n');
});
app.post('/api/admin/users/:id/purge', auth, owner, (req, res) => {
  const id = Number(req.params.id); if (id === req.user.id) return res.status(422).json({ error: 'self' });
  const ids = db.prepare("SELECT m.id,m.room_id FROM lm_msgs m JOIN lm_rooms r ON r.id=m.room_id WHERE m.user_id=? AND r.kind='room'").all(id);
  for (const m of ids) { db.prepare('UPDATE lm_rooms SET pinned=NULL WHERE pinned=?').run(m.id); db.prepare('DELETE FROM lm_msgs WHERE id=?').run(m.id); broadcastRoom(m.room_id, { t: 'del', id: m.id, room_id: m.room_id }); }
  audit(req.user.id, 'حذف كل رسائل عضو', 'عضو ' + id + ' (' + ids.length + ' رسالة)'); res.json({ ok: true, deleted: ids.length });
});
app.post('/api/admin/invite', auth, owner, (req, res) => {
  if (req.body.action === 'rotate') { const c = 'wavio-' + crypto.randomBytes(6).toString('hex'); putSet('invite', c); putSet('closed', '0'); audit(req.user.id, 'تغيير كود الدعوة', ''); return res.json({ invite: c, closed: false }); }
  if (req.body.action === 'close' || req.body.action === 'open') { putSet('closed', req.body.action === 'close' ? '1' : '0'); audit(req.user.id, req.body.action === 'close' ? 'قفل التسجيل' : 'فتح التسجيل', ''); return res.json({ invite: inviteCode(), closed: req.body.action === 'close' }); }
  res.status(422).json({ error: 'action' });
});
app.post('/api/admin/announce', auth, need('msgs.announce'), (req, res) => {
  const text = clean(req.body.text, 300); putSet('ann_text', text); putSet('ann_id', text ? Date.now() : 0);
  audit(req.user.id, text ? 'إعلان للكل' : 'مسح الإعلان', text.slice(0, 80)); broadcast({ t: 'ann', ann: annOf() }); res.json({ ok: true });
});
const annOf = () => { const t = getSet('ann_text'); return t ? { id: Number(getSet('ann_id')), text: t } : null; };
app.get('/api/announcement', auth, (req, res) => res.json({ ann: annOf() }));
app.post('/api/admin/rooms/:id', auth, need('rooms.manage'), (req, res) => {
  const id = Number(req.params.id), r = db.prepare("SELECT id FROM lm_rooms WHERE id=? AND kind='room'").get(id); if (!r) return res.status(404).json({ error: 'nf' });
  const name = clean(req.body.name, 30); if (name.length < 2) return res.status(422).json({ error: 'name' });
  db.prepare('UPDATE lm_rooms SET name=? WHERE id=?').run(name, id); audit(req.user.id, 'تغيير اسم غرفة', name); broadcast({ t: 'rooms' }); res.json({ ok: true });
});
app.delete('/api/admin/rooms/:id', auth, need('rooms.manage'), (req, res) => {
  const id = Number(req.params.id), first = db.prepare("SELECT MIN(id) m FROM lm_rooms WHERE kind='room'").get().m;
  if (id === first) return res.status(422).json({ error: 'main' });
  const r = db.prepare("SELECT name FROM lm_rooms WHERE id=? AND kind='room'").get(id); if (!r) return res.status(404).json({ error: 'nf' });
  db.prepare('DELETE FROM lm_msgs WHERE room_id=?').run(id); db.prepare('DELETE FROM lm_reads WHERE room_id=?').run(id); db.prepare('DELETE FROM lm_rooms WHERE id=?').run(id);
  audit(req.user.id, 'حذف غرفة', r.name); broadcast({ t: 'rooms' }); res.json({ ok: true });
});
app.post('/api/admin/rooms/:id/pin', auth, need('msgs.pin'), (req, res) => {
  const id = Number(req.params.id); if (!db.prepare("SELECT 1 x FROM lm_rooms WHERE id=? AND kind='room'").get(id)) return res.status(404).json({ error: 'nf' });
  const mid = req.body.msg_id ? Number(req.body.msg_id) : null;
  if (mid && !db.prepare('SELECT 1 x FROM lm_msgs WHERE id=? AND room_id=?').get(mid, id)) return res.status(404).json({ error: 'nf' });
  db.prepare('UPDATE lm_rooms SET pinned=? WHERE id=?').run(mid, id); audit(req.user.id, mid ? 'تثبيت رسالة' : 'إلغاء التثبيت', 'غرفة ' + id);
  broadcast({ t: 'pin', room_id: id, pin: pinOf(id) }); res.json({ ok: true });
});

// live updates: server-sent events + presence + typing
const clients = new Map();
function send(r, o) { r.write('data: ' + JSON.stringify(o) + '\n\n'); }
function broadcast(o) { for (const r of clients.keys()) send(r, o); }
function sendUser(userId, o) { for (const [r, u] of clients) if (u.id === userId) send(r, o); }
function broadcastRoom(roomId, o) {
  const dm = db.prepare('SELECT a,b FROM lm_dm WHERE room_id=?').get(roomId);
  const grp = !dm && db.prepare("SELECT 1 x FROM lm_rooms WHERE id=? AND kind='group'").get(roomId) ? new Set(db.prepare('SELECT user_id FROM lm_members WHERE room_id=?').all(roomId).map(x => x.user_id)) : null;
  for (const [r, u] of clients) if (dm ? (u.id === dm.a || u.id === dm.b) : grp ? grp.has(u.id) : true) send(r, o);
}
function presence() { const m = new Map(); for (const u of clients.values()) m.set(u.id, { id: u.id, nick: u.nick, color: u.color }); return [...m.values()]; }
app.get('/api/stream', auth, (req, res) => {
  res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
  res.flushHeaders(); res.write('retry: 2000\n\n');
  clients.set(res, req.user); broadcast({ t: 'presence', users: presence() });
  const ping = setInterval(() => res.write(': ping\n\n'), 20000);
  req.on('close', () => { clearInterval(ping); clients.delete(res); broadcast({ t: 'presence', users: presence() }); });
});
app.post('/api/rooms/:id/typing', auth, (req, res) => { const id = Number(req.params.id); if (canAccess(req.user.id, id)) broadcastRoom(id, { t: 'typing', room_id: id, id: req.user.id, nick: req.user.nick }); res.json({ ok: true }); });

app.get('/manifest.json', (q, r) => r.json({ name: 'WAVIO', short_name: 'WAVIO', description: 'Connect Without Limits', lang: 'ar', dir: 'rtl', start_url: '/', display: 'standalone', background_color: '#0b1420', theme_color: '#0b1420', icons: [{ src: '/icon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any maskable' }] }));
// the shell must never be cached, so a refresh always picks up a new build
app.use((req, res, next) => { if (req.path === '/' || req.path === '/index.html') res.set('Cache-Control', 'no-store, must-revalidate'); next(); });
app.use(express.static(path.join(__dirname, 'public'), { maxAge: '5m' }));
app.use((req, res) => res.status(404).sendFile(path.join(__dirname, 'public', 'index.html')));
// one place for a thrown error: log a single line instead of a stack dump, and answer API calls with json
app.use((err, req, res, next) => {
  console.error('[err]', req.method, req.originalUrl, (err && (err.code || err.message)) || err);
  if (res.headersSent) return next(err);
  if (req.path.startsWith('/api/')) return res.status(500).json({ error: 'server' });
  res.status(500).type('text').send('حصلت مشكلة، جرب تاني.');
});
// a stray rejected promise must not take the whole site down
process.on('unhandledRejection', e => console.error('[reject]', (e && (e.code || e.message)) || e));
const PORT = process.env.PORT || 3040;
app.listen(PORT, () => console.log('WAVIO listening on ' + PORT));
