const path = require('path'), fs = require('fs');
const DIR = path.join(__dirname, 'data'); fs.mkdirSync(DIR, { recursive: true });
const URL_ = process.env.TURSO_DATABASE_URL || '', TOK = process.env.TURSO_AUTH_TOKEN || '';
function wrap(raw) {
  return new Proxy(raw, { get(t, p) {
    if (p === 'prepare') return (sql) => { const s = t.prepare(sql); const g = s.get.bind(s);
      s.get = (...a) => { const r = g(...a); if (r && r._metadata) { const { _metadata, ...rest } = r; return rest; } return r; }; return s; };
    const v = t[p]; return typeof v === 'function' ? v.bind(t) : v; } });
}
let db;
if (URL_) { const L = require('libsql'); db = wrap(new L(path.join(DIR, 'lamma-replica.db'), { syncUrl: URL_, authToken: TOK, syncInterval: 30 })); }
else { const D = require('better-sqlite3'); db = new D(path.join(DIR, 'lamma.db')); db.pragma('journal_mode = WAL'); }
// all tables prefixed lm_ so they never touch other apps sharing the free database
db.exec(`
CREATE TABLE IF NOT EXISTS lm_users (id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT UNIQUE NOT NULL, nick TEXT NOT NULL, pass TEXT NOT NULL, color INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS lm_sessions (token TEXT PRIMARY KEY, user_id INTEGER NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS lm_rooms (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, created_by INTEGER, created_at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS lm_msgs (id INTEGER PRIMARY KEY AUTOINCREMENT, room_id INTEGER NOT NULL, user_id INTEGER NOT NULL, body TEXT NOT NULL, reply_to INTEGER, created_at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE INDEX IF NOT EXISTS lm_msgs_room ON lm_msgs(room_id, id);
`);
for (const q of [
  "ALTER TABLE lm_users ADD COLUMN role TEXT NOT NULL DEFAULT 'member'",
  "ALTER TABLE lm_users ADD COLUMN banned INTEGER NOT NULL DEFAULT 0",
  "ALTER TABLE lm_users ADD COLUMN msg_count INTEGER NOT NULL DEFAULT 0",
  "ALTER TABLE lm_users ADD COLUMN active_days INTEGER NOT NULL DEFAULT 0",
  "ALTER TABLE lm_users ADD COLUMN last_day TEXT",
  "ALTER TABLE lm_users ADD COLUMN bonus INTEGER NOT NULL DEFAULT 0",
  "ALTER TABLE lm_rooms ADD COLUMN kind TEXT NOT NULL DEFAULT 'room'",
  "ALTER TABLE lm_msgs ADD COLUMN img TEXT",
  "ALTER TABLE lm_users ADD COLUMN muted_until INTEGER NOT NULL DEFAULT 0",
  "ALTER TABLE lm_rooms ADD COLUMN pinned INTEGER",
  "ALTER TABLE lm_rooms ADD COLUMN pass TEXT",
  "ALTER TABLE lm_users ADD COLUMN verified INTEGER NOT NULL DEFAULT 0",
  "ALTER TABLE lm_users ADD COLUMN bio TEXT NOT NULL DEFAULT ''",
  "ALTER TABLE lm_users ADD COLUMN status TEXT NOT NULL DEFAULT ''",
  "ALTER TABLE lm_users ADD COLUMN hide_online INTEGER NOT NULL DEFAULT 0",
  "ALTER TABLE lm_users ADD COLUMN dm_policy TEXT NOT NULL DEFAULT 'all'",
  "ALTER TABLE lm_msgs ADD COLUMN edited_at TEXT",
  "ALTER TABLE lm_msgs ADD COLUMN deleted INTEGER NOT NULL DEFAULT 0",
  "ALTER TABLE lm_users ADD COLUMN cos TEXT NOT NULL DEFAULT '{}'",
  "ALTER TABLE lm_users ADD COLUMN seen_tier INTEGER NOT NULL DEFAULT 0",
  "ALTER TABLE lm_msgs ADD COLUMN kind TEXT NOT NULL DEFAULT 'msg'",
  "ALTER TABLE lm_users ADD COLUMN avatar TEXT NOT NULL DEFAULT ''",
]) { try { db.exec(q); } catch (e) {} }
db.exec(`
CREATE TABLE IF NOT EXISTS lm_reacts (msg_id INTEGER NOT NULL, user_id INTEGER NOT NULL, emoji TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')), PRIMARY KEY(msg_id, user_id));
CREATE TABLE IF NOT EXISTS lm_hidden (msg_id INTEGER NOT NULL, user_id INTEGER NOT NULL, PRIMARY KEY(msg_id, user_id));
CREATE TABLE IF NOT EXISTS lm_members (room_id INTEGER NOT NULL, user_id INTEGER NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')), PRIMARY KEY(room_id, user_id));
CREATE TABLE IF NOT EXISTS lm_settings (k TEXT PRIMARY KEY, v TEXT);
CREATE TABLE IF NOT EXISTS lm_audit (id INTEGER PRIMARY KEY AUTOINCREMENT, admin INTEGER, action TEXT NOT NULL, detail TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS lm_dm (room_id INTEGER PRIMARY KEY, a INTEGER NOT NULL, b INTEGER NOT NULL, UNIQUE(a,b));
CREATE TABLE IF NOT EXISTS lm_reads (user_id INTEGER NOT NULL, room_id INTEGER NOT NULL, last_id INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(user_id, room_id));
CREATE TABLE IF NOT EXISTS lm_quick (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, body TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS lm_folders (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, name TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS lm_folder_rooms (folder_id INTEGER NOT NULL, room_id INTEGER NOT NULL, PRIMARY KEY(folder_id, room_id));
CREATE TABLE IF NOT EXISTS lm_badges (user_id INTEGER NOT NULL, key TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')), PRIMARY KEY(user_id,key));
CREATE TABLE IF NOT EXISTS lm_posts (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, body TEXT NOT NULL DEFAULT '', img TEXT, deleted INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS lm_post_likes (post_id INTEGER NOT NULL, user_id INTEGER NOT NULL, PRIMARY KEY(post_id, user_id));
CREATE TABLE IF NOT EXISTS lm_saved (user_id INTEGER NOT NULL, msg_id INTEGER NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')), PRIMARY KEY(user_id, msg_id));
CREATE TABLE IF NOT EXISTS lm_post_comments (id INTEGER PRIMARY KEY AUTOINCREMENT, post_id INTEGER NOT NULL, user_id INTEGER NOT NULL, body TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS lm_rewards (user_id INTEGER NOT NULL, key TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')), PRIMARY KEY(user_id,key));
CREATE TABLE IF NOT EXISTS lm_coins (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, delta INTEGER NOT NULL, reason TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE INDEX IF NOT EXISTS lm_coins_u ON lm_coins(user_id, id);
CREATE TABLE IF NOT EXISTS lm_reports (id INTEGER PRIMARY KEY AUTOINCREMENT, msg_id INTEGER NOT NULL, reporter INTEGER NOT NULL, reason TEXT, body TEXT, author INTEGER, status TEXT NOT NULL DEFAULT 'open', created_at TEXT NOT NULL DEFAULT (datetime('now')));
`);
// speed: counts and lookups by user and by post, which every profile, leaderboard and feed read does.
// kept here so every table above already exists.
db.exec(`
CREATE INDEX IF NOT EXISTS lm_msgs_user ON lm_msgs(user_id, id);
CREATE INDEX IF NOT EXISTS lm_members_user ON lm_members(user_id, room_id);
CREATE INDEX IF NOT EXISTS lm_posts_user ON lm_posts(user_id, id);
CREATE INDEX IF NOT EXISTS lm_post_comments_p ON lm_post_comments(post_id, id);
CREATE INDEX IF NOT EXISTS lm_reports_status ON lm_reports(status, id);
`);
if (!db.prepare("SELECT 1 x FROM lm_rooms WHERE kind='room'").get()) db.prepare("INSERT INTO lm_rooms (name) VALUES ('العامة')").run();
// Turso keeps a local replica: after a write, pull it back before answering, or the next read
// (owned items, coin balance) can still show the old state. No-op on a plain local sqlite file.
db.syncNow = async () => { if (!URL_) return; try { await db.sync(); } catch (e) {} };
// this libsql build has no periodic pull of its own, so the replica is refreshed on a timer here;
// without it the live site keeps reading the state it had when the process started.
if (URL_) setInterval(() => { db.syncNow(); }, 5000).unref();
module.exports = db;
// boosts: added last, after lm_posts exists, so a fresh database gets the column too
for (const q of [
  "ALTER TABLE lm_posts ADD COLUMN boost_until INTEGER NOT NULL DEFAULT 0",
  "ALTER TABLE lm_rooms ADD COLUMN boost_until INTEGER NOT NULL DEFAULT 0",
]) { try { db.exec(q); } catch (e) {} }
