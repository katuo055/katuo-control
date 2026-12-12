"""FadeHost -> Cloudflare D1 sync and limited admin settings job bridge.

The Bot remains the sole authority for XP, badges and moderation records.
No inbound port or publicly reachable endpoint is required on FadeHost.
Set CLOUD_API_URL + CLOUD_SYNC_SECRET on BOTH the Bot and Cloudflare.
"""
from __future__ import annotations

import asyncio
import logging
import os
import time

import aiohttp
import discord
from discord.ext import commands, tasks

log = logging.getLogger('katuo_cloud_bridge')


class CloudBridge(commands.Cog):
    def __init__(self, bot: commands.Bot):
        self.bot = bot
        self.api = os.getenv('CLOUD_API_URL', '').rstrip('/')
        self.key = os.getenv('CLOUD_SYNC_SECRET', '')
        self.last_full: dict[int, int] = {}
        self.last_sync: dict[int, int] = {}
        self.last_config: dict[int, int] = {}
        self.session: aiohttp.ClientSession | None = None
        # Initialize from the deployed runtime, not from a local .env copy.
        # Do not print URL tokens or secret values in logs.
        self.enabled = bool(self.api and self.key)
        log.info('Cloud bridge loaded: api_present=%s, secret_present=%s, bot_ready=%s',
                 bool(self.api), bool(self.key), self.bot.is_ready())
        if not self.enabled:
            log.warning('Cloud bridge inactive: set CLOUD_API_URL and CLOUD_SYNC_SECRET in FadeHost and redeploy')

    async def cog_load(self):
        # The extension is loaded in setup_hook, before Discord is READY.
        # Starting from on_ready makes startup state explicit and debuggable.
        if self.enabled and self.bot.is_ready():
            self._start_sync('cog_load')
        elif self.enabled:
            log.info('Cloud bridge waiting for Discord READY event')

    @commands.Cog.listener()
    async def on_ready(self):
        if self.enabled:
            self._start_sync('on_ready')

    def _start_sync(self, source: str):
        if self.sync_loop.is_running():
            return
        self.sync_loop.start()
        log.info('Cloud bridge sync loop started from %s, guilds=%d', source, len(self.bot.guilds))

    @tasks.loop(seconds=90)
    async def sync_loop(self):
        log.info('Cloud sync tick: guilds=%d', len(self.bot.guilds))
        if self.session is None or self.session.closed:
            self.session = aiohttp.ClientSession(timeout=aiohttp.ClientTimeout(total=25))
        for guild in self.bot.guilds:
            try:
                await self.sync_guild(guild)
            except Exception:
                log.exception('Cloud data sync failed for guild=%s', guild.id)
        try:
            await self.process_jobs()
        except Exception:
            log.exception('Cloud jobs polling failed')

    @sync_loop.before_loop
    async def before_loop(self):
        log.info('Cloud bridge awaiting Discord READY in loop')
        await self.bot.wait_until_ready()
        log.info('Cloud bridge Discord READY confirmed')

    @sync_loop.error
    async def on_sync_error(self, error: Exception):
        log.error('Cloud sync loop crashed: %s', error,
                  exc_info=(type(error), error, error.__traceback__))

    async def cog_unload(self):
        if self.sync_loop.is_running():
            self.sync_loop.cancel()
        if self.session and not self.session.closed:
            await self.session.close()

    async def request(self, path: str, method: str = 'GET', data: dict | None = None) -> dict:
        assert self.session is not None
        kwargs = {'headers': {'Authorization': 'Bearer ' + self.key}}
        if data is not None:
            kwargs['json'] = data
        async with self.session.request(method, self.api + path, **kwargs) as r:
            result = await r.json(content_type=None)
            if r.status >= 400:
                raise RuntimeError(f'Cloud API {r.status}: {str(result)[:180]}')
            return result

    async def sync_guild(self, guild: discord.Guild):
        gid = guild.id
        t = int(time.time())
        full = gid not in self.last_full or t - self.last_full[gid] > 1800
        settings = await self.bot.db.level_settings(gid)
        # Full configuration snapshots are sent periodically and after applied jobs.
        if full:
            members = await self.bot.db.fetchall(
                'SELECT user_id,display_name,xp,message_count FROM user_xp WHERE guild_id=? ORDER BY user_id',
                (gid,))
        else:
            members = await self.bot.db.fetchall(
                'SELECT user_id,display_name,xp,message_count FROM user_xp WHERE guild_id=? AND last_xp_at>=? ORDER BY user_id',
                (gid, max(0, self.last_sync.get(gid, 0) - 90)))
        achievements = await self.bot.db.fetchall('SELECT * FROM achievements WHERE guild_id=? ORDER BY id LIMIT 200', (gid,))
        grants = await self.bot.db.fetchall(
            'SELECT user_id,achievement_id,unlocked_at FROM member_achievements WHERE guild_id=? ORDER BY unlocked_at DESC LIMIT 400',
            (gid,))
        cases = await self.bot.db.fetchall(
            'SELECT case_id,user_id,moderator_id,action,reason,created_at,quantity,voided_at,expires_at '
            'FROM moderation_cases WHERE guild_id=? ORDER BY case_id DESC LIMIT 200', (gid,))
        config_full = gid not in self.last_config or t - self.last_config[gid] >= 600
        setup = await self.bot.db.settings(gid)
        rules = await self.bot.db.rules(gid)
        automod = await self.bot.db.automod_settings(gid)
        rewards = await self.bot.db.fetchall(
            'SELECT level,role_id FROM level_role_rewards WHERE guild_id=? ORDER BY level LIMIT 50', (gid,))
        role_list = [
            {'id': str(r.id), 'name': r.name, 'position': r.position,
             'color': str(r.color), 'manageable': bool(await self._manageable_reward_role(guild,r))}
            for r in guild.roles if r != guild.default_role and not r.managed
        ][:250]
        replies = await self.bot.db.fetchall(
            'SELECT phrase,response,enabled,channel_id,match_mode,cooldown_seconds '
            'FROM auto_replies WHERE guild_id=? ORDER BY id LIMIT 60', (gid,))
        custom = await self.bot.db.fetchall(
            'SELECT name,response FROM custom_commands WHERE guild_id=? ORDER BY name LIMIT 60', (gid,))
        enabled_reply = await self.bot.db.feature_on(gid, 'auto_reply')
        channel_list = [
            {'id': str(c.id), 'name': c.name, 'category': c.category.name if c.category else '',
             'position': c.position}
            for c in guild.text_channels[:250]
        ]
        setup_values = {k: str(setup.get(k) or '0') for k in (
            'rules_channel_id','welcome_channel_id','log_channel_id',
            'mod_notify_channel_id','achievement_notify_channel_id')}
        setup_values.update({'welcome_enabled': bool(setup['welcome_enabled']),
                             'goodbye_enabled': bool(setup['goodbye_enabled']),
                             'verified_role_id': str(setup.get('verified_role_id') or '0'),
                             'welcome_text': str(setup.get('welcome_text') or ''),
                             'goodbye_text': str(setup.get('goodbye_text') or '')})
        base = {
            'guild_id': str(gid), 'guild_name': guild.name,
            'member_count': int(guild.member_count or len(guild.members)),
            'settings': {
                'enabled': bool(settings['enabled']),
                'cooldown_seconds': int(settings['cooldown_seconds']),
                'announce_levelup': bool(settings['announce_levelup']),
                'xp_min': int(settings['xp_min']),
                'xp_max': int(settings['xp_max']),
            },
        }
        # Each request is bounded so it fits within Cloudflare's worker limits.
        groups = [members[i:i + 75] for i in range(0, len(members), 75)] or [[]]
        for i, group in enumerate(groups):
            first = i == 0
            payload = {
                **base, 'users': group,
                'catalog_full': bool(first and full),
                'achievements': achievements if first else [],
                'grants': grants if first else [],
                'cases': cases if first else [],
                'configuration_sync': bool(first and config_full),
                'setup': setup_values if first and config_full else {},
                'channels': channel_list if first and config_full else [],
                'auto_replies': replies if first and config_full else [],
                'custom_commands': custom if first and config_full else [],
                'features': {'auto_reply': enabled_reply} if first and config_full else {},
                'roles': role_list if first and config_full else [],
                'rules': {'text':rules['text'],'version':rules['version'],
                          'message_id':str(setup.get('rules_message_id') or '0')} if first and config_full else {},
                'level_rewards': [{'level':x['level'],'role_id':str(x['role_id'])} for x in rewards] if first and config_full else [],
                'automod': automod if first and config_full else {},
            }
            await self.request('/api/bot/sync', 'POST', payload)
        if config_full:
            self.last_config[gid] = t
        if full:
            self.last_full[gid] = t
        self.last_sync[gid] = t
        log.info('Cloud sync guild=%s updated_users=%d full=%s', gid, len(members), full)

    async def process_jobs(self):
        jobs = (await self.request('/api/bot/jobs')).get('jobs', [])
        for job in jobs:
            result = 'Unknown'
            ok = False
            try:
                result = await self.execute_job(job)
                self.last_config.pop(int(job['guild_id']), None)
                ok = True
            except Exception as exc:
                result = str(exc)[:350]
                log.warning('Cloud job failed id=%s: %s', job.get('id'), result)
            await self.request('/api/bot/jobs/' + job['id'] + '/result', 'POST', {'ok': ok, 'result': result})

    async def _manageable_reward_role(self, guild: discord.Guild, role: discord.Role) -> bool:
        from services.achievements import safe_reward_role
        return bool(await safe_reward_role(guild,role.id))

    async def execute_job(self, job: dict) -> str:
        guild_id = int(job['guild_id'])
        guild = self.bot.get_guild(guild_id)
        if not guild:
            raise ValueError('Bot is not in this server')
        actor_id = int(job['actor_id'])
        try:
            member = guild.get_member(actor_id) or await guild.fetch_member(actor_id)
        except (discord.Forbidden, discord.NotFound, discord.HTTPException):
            raise PermissionError('Could not verify admin member')
        if not (actor_id == guild.owner_id or member.guild_permissions.administrator
                or member.guild_permissions.manage_guild):
            raise PermissionError('Actor no longer has server management permission')
        action = job.get('action')
        payload = job.get('payload') or {}
        if action == 'level_settings':
            allowed = {'enabled', 'cooldown_seconds', 'announce_levelup','xp_min','xp_max'}
            if not payload or not set(payload).issubset(allowed):
                raise ValueError('Invalid settings payload')
            prior=await self.bot.db.level_settings(guild_id)
            xp_min=payload.get('xp_min',prior['xp_min']);xp_max=payload.get('xp_max',prior['xp_max'])
            if type(xp_min) is not int or type(xp_max) is not int or not 1 <= xp_min <= xp_max <= 1000:
                raise ValueError('XP must be in range 1..1000 with minimum <= maximum')
            for field, value in payload.items():
                if field in ('xp_min','xp_max'):
                    if type(value) is not int or not 1 <= value <= 1000:
                        raise ValueError('Invalid XP amount')
                    numeric=value
                elif field == 'cooldown_seconds':
                    if type(value) is not int or not 10 <= value <= 3600:
                        raise ValueError('Invalid cooldown')
                    numeric = value
                else:
                    if type(value) is not bool:
                        raise ValueError('Invalid switch')
                    numeric = int(value)
                await self.bot.db.set_level_setting(guild_id, field, numeric)
            return 'XP settings applied'
        if action == 'setup_channels':
            fields = {'rules_channel_id', 'welcome_channel_id', 'log_channel_id',
                      'mod_notify_channel_id', 'achievement_notify_channel_id'}
            flags = {'welcome_enabled', 'goodbye_enabled'}
            strings = {'welcome_text', 'goodbye_text'}
            roles = {'verified_role_id'}
            if not payload or set(payload) - (fields | flags | strings | roles):
                raise ValueError('Unsupported setup field')
            values = {}
            for field, value in payload.items():
                if field in flags:
                    if type(value) is not bool:
                        raise ValueError('Expected boolean')
                    values[field] = int(value)
                    continue
                if field in strings:
                    if not isinstance(value, str) or len(value)>900:
                        raise ValueError('Invalid welcome/goodbye message')
                    values[field] = value
                    continue
                if field in roles:
                    if not isinstance(value,str) or not value.isdecimal():
                        raise ValueError('Invalid role ID')
                    if int(value):
                        from services.achievements import safe_reward_role
                        if not await safe_reward_role(guild,int(value)):
                            raise ValueError('Role must be below Bot and contain no staff permissions')
                    values[field] = int(value) or None
                    continue
                if not isinstance(value, str) or not value.isdecimal():
                    raise ValueError('Invalid channel id')
                cid = int(value)
                if cid:
                    ch = guild.get_channel(cid)
                    if not isinstance(ch, discord.TextChannel):
                        raise ValueError('Channel must be a text channel in this server')
                    me = guild.me
                    if not me or not ch.permissions_for(me).send_messages or not ch.permissions_for(me).view_channel:
                        raise PermissionError('Bot cannot send messages to selected channel')
                values[field] = cid or None
                if field == 'rules_channel_id':
                    old_settings = await self.bot.db.settings(guild_id)
                    if int(old_settings.get('rules_channel_id') or 0) != cid:
                        values['rules_message_id'] = None
            await self.bot.db.update_settings(guild_id, **values)
            log.info('Cloud setup applied guild=%s actor=%s fields=%s', guild_id, actor_id, sorted(payload))
            return 'Channel setup saved. Re-publish rules with /rules publish if changed.'
        if action in ('rules_save','rules_publish'):
            from services.rules_service import publish_rules
            if set(payload) != {'text','channel_id','verified_role_id'} or not isinstance(payload.get('text'),str):
                raise ValueError('Invalid rules text')
            content = payload['text'].strip()
            if not 1 <= len(content) <= 3500:
                raise ValueError('Rules must be 1-3500 characters')
            if (not isinstance(payload['channel_id'],str) or not payload['channel_id'].isdecimal()
                    or not isinstance(payload['verified_role_id'],str) or not payload['verified_role_id'].isdecimal()):
                raise ValueError('Invalid channel or role')
            cid=int(payload['channel_id']);role_id=int(payload['verified_role_id'])
            from services.achievements import safe_reward_role
            if cid and not isinstance(guild.get_channel(cid),discord.TextChannel):
                raise ValueError('Invalid rules channel')
            if role_id and not await safe_reward_role(guild,role_id):
                raise ValueError('Verification role is unassignable or has elevated permissions')
            if action == 'rules_publish':
                if not cid or not role_id:
                    raise ValueError('Set rules channel and verified role first')
                conf = await self.bot.db.settings(guild_id)
                from services.achievements import safe_reward_role
                if not isinstance(guild.get_channel(cid),discord.TextChannel):
                    raise ValueError('Set rules channel before publishing')
                if not await safe_reward_role(guild,role_id):
                    raise ValueError('Select an eligible verified role first')
                me=guild.me
                ch=guild.get_channel(cid)
                if not me or not(ch.permissions_for(me).view_channel and ch.permissions_for(me).send_messages
                                 and ch.permissions_for(me).embed_links):
                    raise ValueError('Bot must be able to view/send/embed in rules channel')
            conf = await self.bot.db.settings(guild_id)
            changes={'verified_role_id':role_id or None,'rules_channel_id':cid or None}
            if int(conf.get('rules_channel_id') or 0)!=cid:
                changes['rules_message_id']=None
            await self.bot.db.update_settings(guild_id,**changes)
            current = await self.bot.db.rules(guild_id)
            if current['text'] != content:
                await self.bot.db.update_rules(guild_id,content)
            if action == 'rules_publish':
                return await publish_rules(self.bot,guild)
            return 'Rules saved (not published)'
        if action in ('level_reward_set','level_reward_remove'):
            if type(payload.get('level')) is not int or not 1 <= payload['level'] <= 1000:
                raise ValueError('Level must be 1-1000')
            level=payload['level']
            if action=='level_reward_remove':
                if set(payload) != {'level'}: raise ValueError('Invalid removal payload')
                await self.bot.db.execute('DELETE FROM level_role_rewards WHERE guild_id=? AND level=?',(guild_id,level))
                return f'Level {level} reward removed'
            if set(payload) != {'level','role_id'} or not isinstance(payload['role_id'],str) or not payload['role_id'].isdecimal():
                raise ValueError('Invalid role selection')
            from services.achievements import safe_reward_role
            role=await safe_reward_role(guild,int(payload['role_id']))
            if role is None: raise ValueError('Role cannot be managed or grant staff privileges')
            existing=await self.bot.db.fetchone('SELECT COUNT(*) AS n FROM level_role_rewards WHERE guild_id=?',(guild_id,))
            has=await self.bot.db.fetchone('SELECT 1 FROM level_role_rewards WHERE guild_id=? AND level=?',(guild_id,level))
            if not has and existing['n'] >= 30: raise ValueError('Max 30 level rewards')
            await self.bot.db.execute('INSERT INTO level_role_rewards(guild_id,level,role_id) VALUES(?,?,?) '
                                      'ON CONFLICT(guild_id,level) DO UPDATE SET role_id=excluded.role_id',
                                      (guild_id,level,role.id))
            return f'Level {level} reward saved'
        if action=='achievement_role_set':
            if set(payload) != {'badge_id','role_id'} or type(payload['badge_id']) is not int:
                raise ValueError('Invalid badge')
            if not isinstance(payload['role_id'],str) or not payload['role_id'].isdecimal():
                raise ValueError('Invalid reward role')
            role_id=int(payload['role_id'])
            if role_id:
                from services.achievements import safe_reward_role
                if not await safe_reward_role(guild,role_id):
                    raise ValueError('Role cannot be managed or grant staff privileges')
            badge=await self.bot.db.fetchone('SELECT id FROM achievements WHERE guild_id=? AND id=?',
                                            (guild_id,payload['badge_id']))
            if not badge: raise ValueError('Unknown achievement')
            await self.bot.db.execute('UPDATE achievements SET reward_role_id=? WHERE guild_id=? AND id=?',
                                      (role_id,guild_id,payload['badge_id']))
            return 'Achievement reward role updated'
        if action=='automod_settings':
            allowed={'enabled','flood_enabled','flood_count','flood_seconds','duplicate_enabled',
                     'duplicate_count','duplicate_seconds','invite_enabled','action','timeout_minutes'}
            if not payload or set(payload)-allowed: raise ValueError('Invalid automod fields')
            for k,v in payload.items():
                if k=='action':
                    if v not in ('delete','timeout'): raise ValueError('Invalid automod action')
                elif k in ('flood_count','duplicate_count'):
                    if type(v) is not int or not 2 <= v <= 20: raise ValueError('Invalid count')
                elif k in ('flood_seconds','duplicate_seconds'):
                    if type(v) is not int or not 2 <= v <= 120: raise ValueError('Invalid time window')
                elif k=='timeout_minutes':
                    if type(v) is not int or not 1 <= v <= 10080: raise ValueError('Invalid timeout')
                elif type(v) is not bool: raise ValueError('Invalid toggle')
            await self.bot.db.update_automod(guild_id,**{k:int(v) if type(v) is bool else v for k,v in payload.items()})
            return 'Auto moderation settings updated'
        if action == 'feature_toggle':
            if set(payload) != {'name', 'enabled'} or payload['name'] != 'auto_reply' or type(payload['enabled']) is not bool:
                raise ValueError('Invalid feature configuration')
            await self.bot.db.execute(
                'INSERT INTO server_features(guild_id,feature,enabled) VALUES(?,?,?) '
                'ON CONFLICT(guild_id,feature) DO UPDATE SET enabled=excluded.enabled',
                (guild_id, 'auto_reply', int(payload['enabled'])))
            return 'Automatic reply feature updated'
        if action in ('autoreply_upsert', 'autoreply_remove', 'autoreply_toggle'):
            phrase = str(payload.get('phrase') or '').strip()
            if not 2 <= len(phrase) <= 100:
                raise ValueError('Phrase must be 2-100 chars')
            if action == 'autoreply_remove':
                await self.bot.db.execute('DELETE FROM auto_replies WHERE guild_id=? AND phrase=?', (guild_id, phrase))
                return 'Auto reply removed'
            if action == 'autoreply_toggle':
                if type(payload.get('enabled')) is not bool:
                    raise ValueError('Invalid enabled value')
                await self.bot.db.execute('UPDATE auto_replies SET enabled=? WHERE guild_id=? AND phrase=?',
                                          (int(payload['enabled']), guild_id, phrase))
                return 'Auto reply toggled'
            response = str(payload.get('response') or '')
            if not 1 <= len(response) <= 1800 or payload.get('match_mode') not in ('contains','exact','starts_with'):
                raise ValueError('Invalid reply or match mode')
            cd = payload.get('cooldown_seconds')
            if type(cd) is not int or not 10 <= cd <= 3600:
                raise ValueError('Cooldown must be 10-3600 seconds')
            cid = payload.get('channel_id')
            if not isinstance(cid,str) or not cid.isdecimal():
                raise ValueError('Invalid channel')
            if int(cid) and not isinstance(guild.get_channel(int(cid)), discord.TextChannel):
                raise ValueError('Channel not found')
            if type(payload.get('enabled')) is not bool:
                raise ValueError('Invalid enabled')
            count = await self.bot.db.fetchone('SELECT COUNT(*) AS n FROM auto_replies WHERE guild_id=?', (guild_id,))
            exists = await self.bot.db.fetchone('SELECT id FROM auto_replies WHERE guild_id=? AND phrase=?', (guild_id, phrase))
            if not exists and count['n'] >= 60:
                raise ValueError('Maximum 60 auto replies per server')
            await self.bot.db.execute("""INSERT INTO auto_replies(guild_id,phrase,response,enabled,channel_id,match_mode,cooldown_seconds)
                 VALUES(?,?,?,?,?,?,?) ON CONFLICT(guild_id,phrase) DO UPDATE SET
                 response=excluded.response,enabled=excluded.enabled,channel_id=excluded.channel_id,
                 match_mode=excluded.match_mode,cooldown_seconds=excluded.cooldown_seconds""" ,
                 (guild_id,phrase,response,int(payload['enabled']),int(cid),payload['match_mode'],cd))
            return 'Auto reply saved'
        if action in ('custom_upsert','custom_remove'):
            import re
            name = str(payload.get('name') or '').lower().strip()
            if not re.fullmatch(r'[a-z0-9_-]{2,28}', name):
                raise ValueError('Invalid command name')
            if action == 'custom_remove':
                await self.bot.db.execute('DELETE FROM custom_commands WHERE guild_id=? AND name=?',(guild_id,name))
                return 'Custom command removed'
            response = str(payload.get('response') or '')
            if not 1 <= len(response) <= 1800:
                raise ValueError('Response must be 1-1800 chars')
            await self.bot.db.execute('INSERT INTO custom_commands(guild_id,name,response) VALUES(?,?,?) '
                                      'ON CONFLICT(guild_id,name) DO UPDATE SET response=excluded.response',
                                      (guild_id,name,response))
            return 'Custom command saved'
        raise ValueError('Unsupported cloud action')


async def setup(bot):
    await bot.add_cog(CloudBridge(bot))