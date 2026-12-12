import discord
from core.common import can_manage_role


class VerificationView(discord.ui.View):
    def __init__(self):
        super().__init__(timeout=None)

    @discord.ui.button(label="Check / 同意して認証", emoji="✅", style=discord.ButtonStyle.success, custom_id="katuo:verify:v1")
    async def verify(self, interaction: discord.Interaction, button: discord.ui.Button):
        guild = interaction.guild
        if guild is None or not isinstance(interaction.user, discord.Member):
            await interaction.response.send_message("サーバー内から認証してください。", ephemeral=True)
            return
        await interaction.response.defer(ephemeral=True, thinking=True)
        bot = interaction.client
        s = await bot.db.settings(guild.id)
        if interaction.channel_id != s["rules_channel_id"] or not interaction.message or interaction.message.id != s["rules_message_id"]:
            await interaction.followup.send("これは古い認証パネルです。最新のルールから認証してください。", ephemeral=True)
            return
        role = guild.get_role(s["verified_role_id"] or 0)
        if role is None:
            await interaction.followup.send("認証ロールがありません。管理者に連絡してください。", ephemeral=True)
            return
        if not can_manage_role(guild, role):
            await interaction.followup.send("Botのロールが認証ロールより下です。管理者に設定を依頼してください。", ephemeral=True)
            return
        rules = await bot.db.rules(guild.id)
        if role not in interaction.user.roles:
            try:
                await interaction.user.add_roles(role, reason=f"Rule agreement v{rules['version']}")
            except discord.Forbidden:
                await interaction.followup.send("ロール付与の権限がありません。管理者に連絡してください。", ephemeral=True)
                return
        await bot.db.save_verification(guild.id, interaction.user.id, rules["version"])
        await interaction.followup.send(
            f"✅ **認証完了！** {role.mention} が付与されました。\n同意したルール: v{rules['version']}",
            ephemeral=True,
            allowed_mentions=discord.AllowedMentions.none(),
        )