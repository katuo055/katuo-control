"""Non-destructive Phase 3 schema and DB extensions."""
from __future__ import annotations
import datetime as dt
from .levels import progress

EXTRA_SCHEMA = """
CREATE TABLE IF NOT EXISTS level_role_rewards (
    guild_id INTEGER NOT NULL,
    level INTEGER NOT NULL CHECK(level BETWEEN 1 AND 1000),
    role_id INTEGER NOT NULL,
    PRIMARY KEY(guild_id, level)
);
CREATE TABLE IF NOT EXISTS level_settings (
    guild_id INTEGER PRIMARY KEY,
    enabled INTEGER NOT NULL DEFAULT 1,
    cooldown_seconds INTEGER NOT NULL DEFAULT 60,
    announce_levelup INTEGER NOT NULL DEFAULT 1,
    xp_min INTEGER NOT NULL DEFAULT 15,
    xp_max INTEGER NOT NULL DEFAULT 25
);
CREATE TABLE IF NOT EXISTS user_xp (
    guild_id INTEGER NOT NULL,
    user_id INTEGER NOT NULL,
    xp INTEGER NOT NULL DEFAULT 0,
    message_count INTEGER NOT NULL DEFAULT 0,
    last_xp_at INTEGER NOT NULL DEFAULT 0,
    display_name TEXT NOT NULL DEFAULT '',
    PRIMARY KEY(guild_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_user_xp_guild ON user_xp(guild_id, xp DESC, user_id);
CREATE INDEX IF NOT EXISTS idx_moderation_recent ON moderation_cases(guild_id, case_id DESC);
"""


class LevelMixin:
    async def init_extra(self):
        async with self.write_lock:
            await self.conn.executescript(EXTRA_SCHEMA)
            async with self.conn.execute('PRAGMA table_info(level_settings)') as c:
                cols={row[1] for row in await c.fetchall()}
            if 'xp_min' not in cols:
                await self.conn.execute('ALTER TABLE level_settings ADD COLUMN xp_min INTEGER NOT NULL DEFAULT 15')
            if 'xp_max' not in cols:
                await self.conn.execute('ALTER TABLE level_settings ADD COLUMN xp_max INTEGER NOT NULL DEFAULT 25')
            await self.conn.commit()

    async def level_settings(self, guild_id: int) -> dict:
        await self.execute('INSERT OR IGNORE INTO level_settings(guild_id) VALUES(?)', (guild_id,))
        return await self.fetchone('SELECT * FROM level_settings WHERE guild_id=?', (guild_id,))

    async def set_level_setting(self, guild_id: int, name: str, value: int) -> None:
        if name not in ('enabled', 'cooldown_seconds', 'announce_levelup', 'xp_min', 'xp_max'):
            raise ValueError('Unsupported level setting')
        if name == 'cooldown_seconds' and not 10 <= value <= 3600:
            raise ValueError('Cooldown must be 10..3600')
        if name in ('xp_min','xp_max') and not 1 <= value <= 1000:
            raise ValueError('XP amount must be 1..1000')
        if name not in ('cooldown_seconds','xp_min','xp_max') and value not in (0, 1):
            raise ValueError('Invalid enabled/disabled value')
        await self.level_settings(guild_id)
        await self.execute(f'UPDATE level_settings SET {name}=? WHERE guild_id=?', (value, guild_id))

    async def give_message_xp(self, guild_id: int, user_id: int, display_name: str,
                              now_seconds: int, amount: int, cooldown: int) -> dict | None:
        """Atomic cooldown and XP increment; None indicates cooldown not elapsed."""
        async with self.write_lock:
            await self.conn.execute(
                'INSERT OR IGNORE INTO user_xp(guild_id,user_id,display_name) VALUES(?,?,?)',
                (guild_id, user_id, display_name[:80]))
            async with self.conn.execute(
                'SELECT xp,message_count,last_xp_at FROM user_xp WHERE guild_id=? AND user_id=?',
                (guild_id, user_id)) as cursor:
                row = await cursor.fetchone()
            if now_seconds < row['last_xp_at'] + cooldown:
                return None
            new_xp = row['xp'] + amount
            await self.conn.execute(
                'UPDATE user_xp SET xp=?,message_count=?,last_xp_at=?,display_name=? '
                'WHERE guild_id=? AND user_id=?',
                (new_xp, row['message_count'] + 1, now_seconds, display_name[:80], guild_id, user_id))
            await self.conn.commit()
        return {'previous': progress(row['xp']), 'current': progress(new_xp), 'gained': amount}

    async def user_level(self, guild_id: int, user_id: int) -> dict:
        row = await self.fetchone('SELECT * FROM user_xp WHERE guild_id=? AND user_id=?', (guild_id,user_id))
        data = {'guild_id': guild_id, 'user_id': user_id, 'xp': 0, 'message_count': 0, 'display_name': ''}
        if row: data.update(row)
        data.update(progress(data['xp']))
        count = await self.fetchone('SELECT COUNT(*) AS n FROM user_xp WHERE guild_id=? AND (xp > ? OR (xp=? AND user_id<?))',
                                    (guild_id, data['xp'], data['xp'], user_id))
        data['rank'] = int(count['n'])+1 if row is not None else None
        return data

    async def leaderboard(self, guild_id: int, limit: int = 50):
        rows = await self.fetchall('SELECT user_id,display_name,xp,message_count FROM user_xp '
                                   'WHERE guild_id=? ORDER BY xp DESC,user_id ASC LIMIT ?',
                                   (guild_id, min(max(limit,1),100)))
        for i, row in enumerate(rows):
            row.update(progress(row['xp']))
            row['rank'] = i + 1
        return rows

    async def global_xp(self, user_id: int, guild_ids: list[int]) -> int:
        if not guild_ids: return 0
        placeholders = ','.join('?' for _ in guild_ids)
        row = await self.fetchone(f'SELECT COALESCE(SUM(xp),0) AS xp FROM user_xp '
                                  f'WHERE user_id=? AND guild_id IN ({placeholders})',
                                  (user_id, *guild_ids))
        return int(row['xp'])

    async def active_strikes(self, guild_id: int, user_id: int) -> int:
        row = await self.fetchone("SELECT COALESCE(SUM(quantity),0) AS n FROM moderation_cases WHERE guild_id=? "
                                  "AND user_id=? AND action='strike' AND voided_at IS NULL", (guild_id,user_id))
        return int(row['n'])

    async def void_strike(self, guild_id: int, case_id: int, moderator_id: int) -> bool:
        async with self.write_lock:
            cur = await self.conn.execute(
                "UPDATE moderation_cases SET voided_at=CURRENT_TIMESTAMP, voided_by=? "
                "WHERE guild_id=? AND case_id=? AND action='strike' AND voided_at IS NULL",
                (moderator_id, guild_id, case_id))
            await self.conn.commit()
            return cur.rowcount == 1

    async def recent_cases(self, guild_id: int, limit: int = 100, action: str = '', user_id: int = 0):
        params = [guild_id]
        where = 'guild_id=?'
        if action:
            where += ' AND action=?'
            params.append(action)
        if user_id:
            where += ' AND user_id=?'
            params.append(user_id)
        params.append(min(max(1, limit), 200))
        return await self.fetchall(
            f'SELECT * FROM moderation_cases WHERE {where} ORDER BY case_id DESC LIMIT ?', tuple(params))

    async def cases_summary(self, guild_id: int) -> dict:
        rows = await self.fetchall('SELECT action, COUNT(*) AS n FROM moderation_cases WHERE guild_id=? GROUP BY action',
                                   (guild_id,))
        return {row['action']: row['n'] for row in rows}

    async def member_cases(self, guild_id: int, user_id: int, limit: int = 100):
        return await self.recent_cases(guild_id, limit=limit, user_id=user_id)