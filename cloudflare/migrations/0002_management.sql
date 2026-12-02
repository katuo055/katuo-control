-- Cloud V2 tables. Safe to apply repeatedly; existing XP and achievements are not touched.
CREATE TABLE IF NOT EXISTS guild_setup (
 guild_id TEXT PRIMARY KEY,
 rules_channel_id TEXT NOT NULL DEFAULT '0',
 welcome_channel_id TEXT NOT NULL DEFAULT '0',
 log_channel_id TEXT NOT NULL DEFAULT '0',
 mod_notify_channel_id TEXT NOT NULL DEFAULT '0',
 achievement_notify_channel_id TEXT NOT NULL DEFAULT '0',
 welcome_enabled INTEGER NOT NULL DEFAULT 1,
 goodbye_enabled INTEGER NOT NULL DEFAULT 1,
 updated_at INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS guild_channels (
 guild_id TEXT NOT NULL, channel_id TEXT NOT NULL,
 name TEXT NOT NULL, category TEXT NOT NULL DEFAULT '',
 position INTEGER NOT NULL DEFAULT 0,
 PRIMARY KEY (guild_id, channel_id)
);
CREATE TABLE IF NOT EXISTS auto_replies (
 guild_id TEXT NOT NULL, phrase TEXT NOT NULL, response TEXT NOT NULL,
 enabled INTEGER NOT NULL DEFAULT 1, channel_id TEXT NOT NULL DEFAULT '0',
 match_mode TEXT NOT NULL DEFAULT 'contains',
 cooldown_seconds INTEGER NOT NULL DEFAULT 60,
 PRIMARY KEY (guild_id, phrase)
);
CREATE TABLE IF NOT EXISTS custom_commands (
 guild_id TEXT NOT NULL, name TEXT NOT NULL, response TEXT NOT NULL,
 PRIMARY KEY (guild_id, name)
);
CREATE TABLE IF NOT EXISTS guild_features (
 guild_id TEXT PRIMARY KEY, auto_reply_enabled INTEGER NOT NULL DEFAULT 1
);
