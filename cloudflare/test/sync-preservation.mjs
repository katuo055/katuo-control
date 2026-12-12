import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import worker from '../src/index.js';

const database = new DatabaseSync(':memory:');
database.exec(readFileSync(new URL('../migrations/0001_init.sql', import.meta.url), 'utf8'));

const guild = '123456789012345678';
const member = '234567890123456789';
database.prepare('INSERT INTO guilds(guild_id, name) VALUES (?, ?)').run(guild, 'V1');
database.prepare('INSERT INTO user_xp(guild_id, user_id, xp) VALUES (?, ?, ?)').run(guild, member, 840);
database.prepare('INSERT INTO achievements(guild_id, badge_id, name) VALUES (?, ?, ?)').run(guild, 1, 'V1 Badge');
database.prepare('INSERT INTO achievement_grants VALUES (?, ?, ?, ?)').run(guild, member, 1, 100);
database.prepare('INSERT INTO moderation_cases(guild_id, case_id, user_id, moderator_id, action, reason, created_at) VALUES (?, 1, ?, ?, ?, ?, ?)').run(guild, member, member, 'warn', 'Fixture', '2026-01-01');

const env = {
  BOT_SYNC_SECRET: 'local-fixture',
  DB: {
    prepare(sql) {
      return this.statement(sql, []);
    },
    statement(sql, params) {
      return {
        bind: (...values) => this.statement(sql, values),
        first: async () => database.prepare(sql).get(...params),
        all: async () => ({ results: database.prepare(sql).all(...params) }),
        run: () => database.prepare(sql).run(...params),
      };
    },
    async batch(statements) {
      database.exec('BEGIN');
      try {
        const results = statements.map(statement => statement.run());
        database.exec('COMMIT');
        return results;
      } catch (error) {
        database.exec('ROLLBACK');
        throw error;
      }
    },
  },
};

const preservedTables = ['user_xp', 'moderation_cases'];
const readPreservedRows = () => preservedTables.map(table => database.prepare('SELECT * FROM ' + table).all());
const before = readPreservedRows();

for (let attempt = 0; attempt < 2; attempt++) {
  const response = await worker.fetch(new Request('https://test.invalid/api/bot/sync', {
    method: 'POST',
    headers: { authorization: 'Bearer local-fixture' },
    body: JSON.stringify({
      guild_id: guild,
      catalog_full: true,
      users: [],
      cases: [],
      achievements: [{ id: 2, name: 'Synced Badge' }],
      grants: [{ user_id: member, achievement_id: 2, unlocked_at: 200 }],
    }),
  }), env);
  assert.equal(response.status, 200, await response.text());
  assert.deepEqual(readPreservedRows(), before);
  assert.deepEqual(database.prepare('SELECT name FROM achievements ORDER BY badge_id').all().map(row => row.name), ['V1 Badge', 'Synced Badge']);
  assert.deepEqual(database.prepare('SELECT unlocked_at FROM achievement_grants ORDER BY badge_id').all().map(row => row.unlocked_at), [100, 200]);
}
database.close();
