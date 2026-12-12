"""Per-server leveling; optional public level-up notifications."""
from __future__ import annotations
import secrets
import time
import logging
import discord
from discord import app_commands
from discord.ext import commands
from core.common import check_admin, reply, embed
from services.achievements import evaluate_member, safe_reward_role

log = logging.getLogger(__name__)


@app_commands.guild_only()
class Levels(commands.GroupCog, group_name='level', group_description='レベル・XP・ランキング'):
    def __init__(self, bot):
        self.bot = bot

    @commands.Cog.listener()
    async def on_message(self, message: discord.Message):
        if not message.guild or message.author.bot or message.webhook_id or not message.content.strip():
            return
        config = await self.bot.db.level_settings(message.guild.id)
        if not config['enabled']:
            return
        gained = await self.bot.db.give_message_xp(
            message.guild.id, message.author.id, str(message.author.display_name),
            int(time.time()), int(config['xp_min'])+secrets.randbelow(max(1, int(config['xp_max'])-int(config['xp_min'])+1)), config['cooldown_seconds'])
        if not gained:
            return
        # Unlock achievements automatically, independently of level-up alerts.
        member = message.author if isinstance(message.author, discord.Member) else message.guild.get_member(message.author.id)
        if member is not None:
            try:
                await evaluate_member(self.bot, member, gained['current']['xp'], gained['current']['level'])
            except Exception:
                log.exception('Achievement evaluation failed for guild=%s user=%s',
                              message.guild.id, message.author.id)
        if member is not None:
            # Award every reached threshold. Recheck after each qualifying message so
            # an existing member can obtain a newly configured reward without resetting XP.
            try:
                rows = await self.bot.db.fetchall(
                    'SELECT level,role_id FROM level_role_rewards WHERE guild_id=? AND level<=? ORDER BY level LIMIT 50',
                    (message.guild.id, int(gained['current']['level'])))
                for award in rows:
                    role = await safe_reward_role(message.guild, int(award['role_id']))
                    if role is not None and role not in member.roles:
                        await member.add_roles(role, reason=f'Katuo level reward: Level {award["level"]}')
            except (discord.Forbidden, discord.HTTPException):
                log.warning('Failed to award level reward guild=%s user=%s',message.guild.id,member.id)
            except Exception:
                log.exception('Failed to evaluate level rewards')
        if not config['announce_levelup']:
            return
        new_level = gained['current']['level']
        if new_level > gained['previous']['level']:
            try:
                await message.channel.send(
                    f'✨ {message.author.mention} が **Level {new_level}** に到達！',
                    allowed_mentions=discord.AllowedMentions(users=True, roles=False, everyone=False))
            except discord.HTTPException:
                pass

    @app_commands.command(name='rank', description='自分または他のメンバーのレベルを表示')
    async def rank(self, interaction: discord.Interaction, user: discord.Member | None = None):
        who = user or interaction.user
        s = await self.bot.db.user_level(interaction.guild.id, who.id)
        e = embed('LEVEL • MEMBER PROFILE', f'{who.mention}\n**Level {s["level"]}**  |  **{s["xp"]:,} XP**')
        e.add_field(name='次のレベルまで', value=f'{s["remaining"]:,} XP ({s["percent"]}%)')
        e.add_field(name='サーバー内順位', value=f'#{s["rank"]}' if s['rank'] else '未参加')
        e.add_field(name='XP対象メッセージ数', value=f'{s["message_count"]:,}')
        await interaction.response.send_message(embed=e)

    @app_commands.command(name='leaderboard', description='このサーバーのXPランキング')
    async def leaderboard(self, interaction: discord.Interaction):
        rows = await self.bot.db.leaderboard(interaction.guild.id, 10)
        lines = [f'`{row["rank"]:>2}.` <@{row["user_id"]}> — **Lv {row["level"]}** ({row["xp"]:,} XP)'
                 for row in rows]
        await interaction.response.send_message(embed=embed('LEVEL • SERVER RANKING', '\n'.join(lines) or 'まだ記録はありません。'))

    @app_commands.command(name='toggle', description='XPの獲得をON/OFF（サーバー管理者）')
    async def toggle(self, interaction: discord.Interaction, enabled: bool):
        if not await check_admin(interaction): return
        await self.bot.db.set_level_setting(interaction.guild.id, 'enabled', int(enabled))
        await reply(interaction, f'XP獲得を **{"ON" if enabled else "OFF"}** にしました。')

    @app_commands.command(name='cooldown', description='XP獲得間隔を設定（10〜3600秒）')
    async def cooldown(self, interaction: discord.Interaction, seconds: app_commands.Range[int, 10, 3600]):
        if not await check_admin(interaction): return
        await self.bot.db.set_level_setting(interaction.guild.id, 'cooldown_seconds', int(seconds))
        await reply(interaction, f'XP獲得間隔を **{seconds}秒** にしました。')

    @app_commands.command(name='announce', description='レベルアップ通知をON/OFF')
    async def announce(self, interaction: discord.Interaction, enabled: bool):
        if not await check_admin(interaction): return
        await self.bot.db.set_level_setting(interaction.guild.id, 'announce_levelup', int(enabled))
        await reply(interaction, f'レベルアップ通知を **{"ON" if enabled else "OFF"}** にしました。')


async def setup(bot):
    await bot.add_cog(Levels(bot))