CREATE TABLE IF NOT EXISTS guilds (
 guild_id TEXT PRIMARY KEY,
 name TEXT NOT NULL,
 member_count INTEGER NOT NULL DEFAULT 0,
 xp_enabled INTEGER NOT NULL DEFAULT 1,
 cooldown_seconds INTEGER NOT NULL DEFAULT 60,
 announce_levelup INTEGER NOT NULL DEFAULT 1,
 synced_at INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS user_xp (
 guild_id TEXT NOT NULL,
 user_id TEXT NOT NULL,
 display_name TEXT NOT NULL DEFAULT '',
 xp INTEGER NOT NULL DEFAULT 0,
 message_count INTEGER NOT NULL DEFAULT 0,
 PRIMARY KEY (guild_id, user_id)
);
CREATE INDEX IF NOT EXISTS user_xp_rank ON user_xp (guild_id,xp DESC,user_id);
CREATE TABLE IF NOT EXISTS achievements (
 guild_id TEXT NOT NULL,
 badge_id INTEGER NOT NULL,
 name TEXT NOT NULL,
 description TEXT NOT NULL DEFAULT '',
 condition_type TEXT NOT NULL DEFAULT 'xp',
 required_xp INTEGER NOT NULL DEFAULT 0,
 required_level INTEGER NOT NULL DEFAULT 0,
 rarity TEXT NOT NULL DEFAULT 'common',
 category TEXT NOT NULL DEFAULT 'level',
 is_secret INTEGER NOT NULL DEFAULT 0,
 icon TEXT NOT NULL DEFAULT '',
 image_url TEXT NOT NULL DEFAULT '',
 reward_role_id TEXT NOT NULL DEFAULT '0',
 PRIMARY KEY (guild_id, badge_id)
);
CREATE TABLE IF NOT EXISTS achievement_grants (
 guild_id TEXT NOT NULL,user_id TEXT NOT NULL,badge_id INTEGER NOT NULL,
 unlocked_at INTEGER NOT NULL,
 PRIMARY KEY (guild_id,user_id,badge_id)
);
CREATE TABLE IF NOT EXISTS moderation_cases (
 guild_id TEXT NOT NULL, case_id INTEGER NOT NULL,user_id TEXT NOT NULL,
 moderator_id TEXT NOT NULL,action TEXT NOT NULL,reason TEXT NOT NULL,
 created_at TEXT NOT NULL,quantity INTEGER NOT NULL DEFAULT 1,
 voided_at TEXT,expires_at TEXT,
 PRIMARY KEY(guild_id,case_id)
);
CREATE TABLE IF NOT EXISTS login_grants (
 grant_hash TEXT PRIMARY KEY, discord_id TEXT NOT NULL,
 username TEXT NOT NULL, avatar TEXT NOT NULL DEFAULT '',
 access_cipher TEXT NOT NULL, token_expires_at INTEGER NOT NULL,
 expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
 session_hash TEXT PRIMARY KEY,discord_id TEXT NOT NULL,
 username TEXT NOT NULL,avatar TEXT NOT NULL DEFAULT '',
 access_cipher TEXT NOT NULL,token_expires_at INTEGER NOT NULL,
 expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS jobs (
 id TEXT PRIMARY KEY,guild_id TEXT NOT NULL,actor_id TEXT NOT NULL,
 action TEXT NOT NULL,payload TEXT NOT NULL,
 status TEXT NOT NULL DEFAULT 'queued',result TEXT NOT NULL DEFAULT '',
 created_at INTEGER NOT NULL,finished_at INTEGER
);
CREATE INDEX IF NOT EXISTS jobs_pending ON jobs(status,created_at);