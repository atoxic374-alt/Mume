const {
    ActionRowBuilder,
    ButtonBuilder,
    ButtonStyle,
    ChannelType,
    EmbedBuilder,
    PermissionFlagsBits,
} = require('discord.js');
const { owners } = require('../../config');
const { getEmbedColor } = require('../../utils/embedColor');

const MAX_VOICE_CHANNELS = 50;
const CONFIRMATION_TIMEOUT_MS = 60_000;

function parseCategoryId(value) {
    const raw = String(value || '').trim();
    const mention = raw.match(/^<#(\d{15,20})>$/);
    if (mention) return mention[1];
    return /^\d{15,20}$/.test(raw) ? raw : null;
}

function isVoiceChannel(channel) {
    return channel?.type === ChannelType.GuildVoice || channel?.type === ChannelType.GuildStageVoice;
}

function clipped(value, max = 1000) {
    const text = String(value || '');
    return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

module.exports = {
    name: 'bots',
    aliases: [],
    async execute(client, message, args) {
        if (!message.guild || !message.member) return;

        const usage = `الاستخدام: \`${client.prefix || '!'}bots <كاتوقري ID أو منشن> <عدد الرومات>\`\nمثال: \`${client.prefix || '!'}bots 123456789012345678 20\``;
        if (!(owners || []).map(String).includes(String(message.author.id))) {
            return message.reply('❌ هذا الأمر متاح لأونرات البوت فقط.').catch(() => {});
        }
        if (!message.member.permissions.has(PermissionFlagsBits.KickMembers)) {
            return message.reply('❌ يلزمك امتلاك صلاحية **Kick Members** لاستخدام هذا الأمر.').catch(() => {});
        }

        const categoryId = parseCategoryId(args[0]);
        const roomCount = Number(args[1]);
        if (!categoryId || !Number.isInteger(roomCount) || roomCount < 1 || roomCount > MAX_VOICE_CHANNELS) {
            return message.reply(`${usage}\nالعدد يجب أن يكون من 1 إلى ${MAX_VOICE_CHANNELS}.`).catch(() => {});
        }

        const me = message.guild.members.me || await message.guild.members.fetch(client.user.id).catch(() => null);
        if (!me?.permissions.has(PermissionFlagsBits.KickMembers)) {
            return message.reply('❌ البوت نفسه يحتاج إلى صلاحية **Kick Members** في هذا السيرفر.').catch(() => {});
        }

        const category = await message.guild.channels.fetch(categoryId).catch(() => null);
        if (!category || category.type !== ChannelType.GuildCategory) {
            return message.reply('❌ لم أجد كاتوقري صالحة بهذا المنشن أو الـ ID.').catch(() => {});
        }

        const children = await message.guild.channels.fetch().catch(() => message.guild.channels.cache);
        const voiceChannels = [...children.values()]
            .filter(channel => channel.parentId === category.id && isVoiceChannel(channel))
            .sort((a, b) => a.rawPosition - b.rawPosition || a.id.localeCompare(b.id))
            .slice(0, roomCount);

        if (!voiceChannels.length) {
            return message.reply(`لا توجد رومات صوتية داخل الكاتوقري **${category.name}**.`).catch(() => {});
        }

        const scannedIds = new Set(voiceChannels.map(channel => channel.id));
        const targetsById = new Map();
        let notKickable = 0;

        for (const channel of voiceChannels) {
            for (const member of channel.members.values()) {
                if (!member.user.bot || member.id === client.user.id) continue;
                if (!member.kickable) {
                    notKickable++;
                    continue;
                }
                targetsById.set(member.id, member);
            }
        }

        const targets = [...targetsById.values()];
        const channelSummary = voiceChannels
            .map((channel, index) => `${index + 1}. <#${channel.id}>`)
            .join('\n');
        const botSummary = targets.length
            ? clipped(targets.slice(0, 15).map(member => `• ${member.user.tag || member.user.username} (<@${member.id}>)`).join('\n'), 900)
                + (targets.length > 15 ? `\n… و${targets.length - 15} بوتًا آخر.` : '')
            : 'لم يتم العثور على بوتات قابلة للطرد في الرومات المحددة.';

        const embed = new EmbedBuilder()
            .setColor(getEmbedColor(client))
            .setTitle('Bot Kick Preview')
            .setDescription([
                `**Category:** <#${category.id}>`,
                `**Rooms scanned:** ${voiceChannels.length} من أصل ${roomCount} مطلوبة`,
                `**Kickable bots:** ${targets.length}`,
                notKickable ? `**Blocked by role hierarchy:** ${notKickable} بوت لا يمكن طرده بسبب ترتيب الرتب` : null,
                '',
                '**Rooms (بالترتيب):**',
                clipped(channelSummary, 900),
                '',
                '**Bots to kick:**',
                botSummary,
                '',
                'سيُزال البوت من السيرفر، لكنه يستطيع العودة بدعوة جديدة. هذا الأمر لا يحظر الحساب.',
            ].filter(Boolean).join('\n'));

        const confirmId = `bots_kick_confirm_${message.id}`;
        const cancelId = `bots_kick_cancel_${message.id}`;
        const makeButtons = disabled => new ActionRowBuilder().addComponents(
            new ButtonBuilder()
                .setCustomId(confirmId)
                .setLabel('Confirm Kick')
                .setStyle(ButtonStyle.Danger)
                .setDisabled(disabled || targets.length === 0),
            new ButtonBuilder()
                .setCustomId(cancelId)
                .setLabel('Cancel')
                .setStyle(ButtonStyle.Secondary)
                .setDisabled(disabled),
        );

        const panel = await message.reply({ embeds: [embed], components: [makeButtons(false)] }).catch(() => null);
        if (!panel) return;

        const collector = panel.createMessageComponentCollector({
            time: CONFIRMATION_TIMEOUT_MS,
            filter: interaction => interaction.user.id === message.author.id
                && [confirmId, cancelId].includes(interaction.customId),
        });

        collector.on('collect', async interaction => {
            if (interaction.customId === cancelId) {
                await interaction.update({ content: 'تم إلغاء العملية؛ لم يُطرد أي بوت.', embeds: [], components: [] }).catch(() => {});
                collector.stop('cancelled');
                return;
            }

            collector.stop('confirmed');
            await interaction.update({ content: `⏳ جارٍ طرد البوتات المحددة من **${category.name}**...`, embeds: [], components: [makeButtons(true)] }).catch(() => {});

            let kicked = 0;
            let failed = 0;
            for (const originalMember of targets) {
                const member = await message.guild.members.fetch(originalMember.id).catch(() => null);
                if (!member || !member.user.bot || member.id === client.user.id) continue;
                if (!member.voice?.channelId || !scannedIds.has(member.voice.channelId) || !member.kickable) {
                    failed++;
                    continue;
                }
                try {
                    await member.kick(`Requested by ${message.author.tag} via bots command; category ${category.id}`);
                    kicked++;
                } catch (error) {
                    failed++;
                    console.warn(`[bots] failed to kick bot ${member.id}:`, error?.message || error);
                }
            }

            const result = new EmbedBuilder()
                .setColor(getEmbedColor(client))
                .setTitle('Bots Command Completed')
                .setDescription([
                    `**Category:** <#${category.id}>`,
                    `**Rooms scanned:** ${voiceChannels.length}`,
                    `**Kicked:** ${kicked}`,
                    `**Not kicked:** ${failed + notKickable} (تعذر طردهم أو لم يعودوا في الرومات المحددة)`,
                    '',
                    'الطرد يزيل البوت من السيرفر، لكنه لا يمنعه من العودة بدعوة جديدة.',
                ].join('\n'));
            await panel.edit({ content: '', embeds: [result], components: [] }).catch(() => {});
        });

        collector.on('end', (_, reason) => {
            if (reason !== 'confirmed' && reason !== 'cancelled') {
                panel.edit({ content: 'انتهت مهلة التأكيد؛ لم يُطرد أي بوت.', embeds: [], components: [] }).catch(() => {});
            }
        });
    },
};
