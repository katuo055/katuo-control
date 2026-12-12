-- Katuo Control V3: non-destructive, rerunnable migration (after 0001 and 0002).
CREATE TABLE IF NOT EXISTS guild_roles (
 guild_id TEXT NOT NULL,role_id TEXT NOT NULL,name TEXT NOT NULL,
 position INTEGER NOT NULL DEFAULT 0,color TEXT NOT NULL DEFAULT '',
 manageable INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(guild_id,role_id));
CREATE TABLE IF NOT EXISTS guild_verification (
 guild_id TEXT PRIMARY KEY,verified_role_id TEXT NOT NULL DEFAULT '0',
 welcome_text TEXT NOT NULL DEFAULT '',goodbye_text TEXT NOT NULL DEFAULT '');
CREATE TABLE IF NOT EXISTS guild_rules (
 guild_id TEXT PRIMARY KEY, text TEXT NOT NULL DEFAULT '',
 version INTEGER NOT NULL DEFAULT 0, message_id TEXT NOT NULL DEFAULT '0');
CREATE TABLE IF NOT EXISTS level_role_rewards (
 guild_id TEXT NOT NULL,level INTEGER NOT NULL,role_id TEXT NOT NULL,
 PRIMARY KEY(guild_id,level));
CREATE TABLE IF NOT EXISTS guild_level_config (
 guild_id TEXT PRIMARY KEY,xp_min INTEGER NOT NULL DEFAULT 15,
 xp_max INTEGER NOT NULL DEFAULT 25);
CREATE TABLE IF NOT EXISTS guild_automod (
 guild_id TEXT PRIMARY KEY,enabled INTEGER NOT NULL DEFAULT 0,
 flood_enabled INTEGER NOT NULL DEFAULT 1,flood_count INTEGER NOT NULL DEFAULT 5,
 flood_seconds INTEGER NOT NULL DEFAULT 10,duplicate_enabled INTEGER NOT NULL DEFAULT 1,
 duplicate_count INTEGER NOT NULL DEFAULT 3,duplicate_seconds INTEGER NOT NULL DEFAULT 30,
 invite_enabled INTEGER NOT NULL DEFAULT 1,action TEXT NOT NULL DEFAULT 'delete',
 timeout_minutes INTEGER NOT NULL DEFAULT 10);