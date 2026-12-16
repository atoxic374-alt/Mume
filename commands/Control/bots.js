const {
    ActionRowBuilder,
    ButtonBuilder,
    ButtonStyle,
    ChannelType,
    EmbedBuilder,
    PermissionFlagsBits,
} = require('discord.js');
const { owners } = require('../../config');
const { runningBots } = require('../../music');
const { getEmbedColor } = require('../../utils/embedColor');

const MAX_VOICE_CHANNELS = 50;
const MAX_KICKERS = 5;
const CONFIRMATION_TIMEOUT_MS = 60_000;
const GUILD_OPERATION_COOLDOWN_MS = 60_000;
const PER_HELPER_KICK_INTERVAL_MS = 1_000;
const activeGuildOperations = new Set();
const guildCooldownUntil = new Map();
const helperKickQueues = new Map();
const helperLastKickAt = new Map();

async function kickWithThrottle(helperId, kickAction) {
    const previous = helperKickQueues.get(helperId) || Promise.resolve();
    let release;
    const current = new Promise(resolve => { release = resolve; });
    helperKickQueues.set(helperId, current);
    await previous.catch(() => {});

    try {
        const waitMs = Math.max(0, Number(helperLastKickAt.get(helperId) || 0) + PER_HELPER_KICK_INTERVAL_MS - Date.now());
        if (waitMs > 0) await new Promise(resolve => setTimeout(resolve, waitMs));
        return await kickAction();
    } finally {
        helperLastKickAt.set(helperId, Date.now());
        release();
        if (helperKickQueues.get(helperId) === current) helperKickQueues.delete(helperId);
    }
}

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

async function resolveKickHelpers(mainClient, guildId, helperLimit = MAX_KICKERS) {
    const clients = [mainClient, ...runningBots.values()];
    const seen = new Set();
    const candidates = [];

    for (const botClient of clients) {
        const botId = botClient?.user?.id;
        if (!botId || seen.has(botId) || botClient.isReady?.() === false) continue;
        seen.add(botId);

        const guild = botClient.guilds?.cache?.get(guildId);
        if (!guild) continue;

        const me = guild.members.me || guild.members.cache.get(botId);
        if (!me?.permissions?.has(PermissionFlagsBits.KickMembers)) continue;

        candidates.push({ client: botClient, guild, me, id: botId, isMain: botId === mainClient.user?.id });
    }

    const mainHelper = candidates.find(helper => helper.isMain);
    const subHelpers = candidates
        .filter(helper => !helper.isMain)
        .sort((a, b) => b.me.roles.highest.position - a.me.roles.highest.position || a.id.localeCompare(b.id));
    return [mainHelper, ...subHelpers].filter(Boolean).slice(0, helperLimit);
}

function helperCanKick(helper, target, guildOwnerId) {
    if (!helper?.me?.permissions?.has(PermissionFlagsBits.KickMembers)) return false;
    if (!target?.user?.bot || target.id === helper.id || target.id === guildOwnerId) return false;
    try {
        return helper.me.roles.highest.comparePositionTo(target.roles.highest) > 0;
    } catch {
        return false;
    }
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

        const helperLimit = Math.min(MAX_KICKERS, Math.max(1, Math.ceil(voiceChannels.length / 5)));
        const helpers = await resolveKickHelpers(client, message.guild.id, helperLimit);
        if (!helpers.length) {
            return message.reply('❌ لا يوجد بوت متصل داخل السيرفر لديه صلاحية **Kick Members**. أضف الصلاحية للبوت الأساسي أو لأحد البوتات الفرعية المتصلة.').catch(() => {});
        }

        const helperIds = new Set(helpers.map(helper => helper.id));
        const scannedIds = new Set(voiceChannels.map(channel => channel.id));
        const allBotTargets = new Map();

        for (const channel of voiceChannels) {
            for (const member of channel.members.values()) {
                if (!member.user.bot || member.id === client.user.id || helperIds.has(member.id)) continue;
                allBotTargets.set(member.id, member);
            }
        }

        let notKickable = 0;
        const targets = [...allBotTargets.values()].filter(member => {
            const canBeKicked = helpers.some(helper => helperCanKick(helper, member, message.guild.ownerId));
            if (!canBeKicked) notKickable++;
            return canBeKicked;
        });

        const channelSummary = voiceChannels
            .map((channel, index) => `${index + 1}. <#${channel.id}>`)
            .join('\n');
        const botSummary = targets.length
            ? clipped(targets.slice(0, 15).map(member => `• ${member.user.tag || member.user.username} (<@${member.id}>)`).join('\n'), 900)
                + (targets.length > 15 ? `\n… و${targets.length - 15} بوتًا آخر.` : '')
            : 'لم يتم العثور على بوتات قابلة للطرد في الرومات المحددة.';
        const helperSummary = helpers
            .map(helper => `${helper.client.user.tag || helper.client.user.username}${helper.id === client.user.id ? ' (Main)' : ' (Sub)'}`)
            .join('، ');

        const embed = new EmbedBuilder()
            .setColor(getEmbedColor(client))
            .setTitle('Bot Kick Preview')
            .setDescription([
                `**Category:** <#${category.id}>`,
                `**Rooms scanned:** ${voiceChannels.length} من أصل ${roomCount} مطلوبة`,
                `**Kickable bots:** ${targets.length}`,
                `**Helpers:** ${helpers.length} من ${helperLimit} متاحة حسب عدد الرومات — ${helperSummary}`,
                notKickable ? `**Blocked by role hierarchy:** ${notKickable} بوت لا يستطيع أي بوت مساعد طرده بسبب ترتيب الرتب` : null,
                '',
                '**Rooms (بالترتيب):**',
                clipped(channelSummary, 900),
                '',
                '**Bots to kick:**',
                botSummary,
                '',
                'يوزع الأمر الأهداف على البوت الأساسي والبوتات الفرعية المؤهلة. وإذا تعذر استخدام الأساسي، يعتمد على البوتات الفرعية المتاحة. سيُزال البوت من السيرفر، لكنه يستطيع العودة بدعوة جديدة؛ هذا الأمر لا يحظر الحساب.',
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

            const guildId = message.guild.id;
            if (activeGuildOperations.has(guildId)) {
                await interaction.update({ content: 'توجد عملية طرد أخرى قيد التنفيذ في هذا السيرفر؛ لم يبدأ أي طرد جديد.', embeds: [], components: [] }).catch(() => {});
                collector.stop('busy');
                return;
            }
            const remainingCooldown = Number(guildCooldownUntil.get(guildId) || 0) - Date.now();
            if (remainingCooldown > 0) {
                const seconds = Math.ceil(remainingCooldown / 1000);
                await interaction.update({ content: `يرجى الانتظار ${seconds} ثانية قبل بدء عملية طرد جديدة في هذا السيرفر.`, embeds: [], components: [] }).catch(() => {});
                collector.stop('cooldown');
                return;
            }

            activeGuildOperations.add(guildId);
            collector.stop('confirmed');
            try {
            await interaction.update({ content: `⏳ جارٍ طرد البوتات المحددة من **${category.name}** بمساعدة ${helpers.length} بوت...`, embeds: [], components: [makeButtons(true)] }).catch(() => {});

            const currentHelpers = helpers
                .map(helper => {
                    if (helper.client.isReady?.() === false) return null;
                    const guild = helper.client.guilds.cache.get(message.guild.id);
                    const me = guild?.members.me || guild?.members.cache.get(helper.id);
                    if (!guild || !me?.permissions?.has(PermissionFlagsBits.KickMembers)) return null;
                    return { ...helper, guild, me };
                })
                .filter(Boolean);
            const kickedIds = new Set();
            let failed = notKickable;
            const queues = new Map(currentHelpers.map(helper => [helper.id, []]));
            for (const target of targets) {
                const eligibleHelpers = currentHelpers.filter(helper =>
                    helperCanKick(helper, target, message.guild.ownerId),
                );
                if (!eligibleHelpers.length) {
                    failed++;
                    continue;
                }
                const helper = eligibleHelpers.reduce((leastBusy, candidate) =>
                    queues.get(candidate.id).length < queues.get(leastBusy.id).length ? candidate : leastBusy,
                );
                queues.get(helper.id).push(target);
            }

            async function processHelperQueue(helper, queue) {
                for (const originalTarget of queue) {
                    const liveTarget = await message.guild.members.fetch(originalTarget.id).catch(() => null);
                    if (!liveTarget || !liveTarget.user.bot) continue;
                    if (!liveTarget.voice?.channelId || !scannedIds.has(liveTarget.voice.channelId)) {
                        failed++;
                        continue;
                    }
                    if (!helperCanKick(helper, liveTarget, message.guild.ownerId)) {
                        failed++;
                        continue;
                    }

                    const helperGuild = helper.client.guilds.cache.get(message.guild.id);
                    if (!helperGuild) {
                        failed++;
                        continue;
                    }
                    const helperTarget = await helperGuild.members.fetch(liveTarget.id).catch(() => null);
                    if (!helperTarget?.user?.bot || !helperTarget.kickable) {
                        failed++;
                        continue;
                    }
                    try {
                        await kickWithThrottle(helper.id, () =>
                            helperTarget.kick(`Requested by ${message.author.tag} via bots command; category ${category.id}`),
                        );
                        kickedIds.add(liveTarget.id);
                    } catch (error) {
                        failed++;
                        console.warn(`[bots] ${helper.client.user.username} failed to kick ${liveTarget.id}:`, error?.message || error);
                    }
                }
            }

            const activeQueues = currentHelpers
                .map(helper => ({ helper, queue: queues.get(helper.id) }))
                .filter(item => item.queue.length > 0)
                .slice(0, MAX_KICKERS);
            const workerCount = activeQueues.length;
            await Promise.allSettled(activeQueues.map(({ helper, queue }) => processHelperQueue(helper, queue)));

            await new Promise(resolve => setTimeout(resolve, 1_000));
            const remainingBots = new Map();
            for (const channel of voiceChannels) {
                for (const member of channel.members.values()) {
                    if (!member.user.bot || member.id === client.user.id || helperIds.has(member.id)) continue;
                    remainingBots.set(member.id, member);
                }
            }
            const remainingSummary = [...remainingBots.values()]
                .slice(0, 10)
                .map(member => `• ${member.user.tag || member.user.username} (<@${member.id}>)`)
                .join('\n');

            const result = new EmbedBuilder()
                .setColor(getEmbedColor(client))
                .setTitle('Bots Command Completed')
                .setDescription([
                    `**Category:** <#${category.id}>`,
                    `**Rooms scanned:** ${voiceChannels.length}`,
                    `**Helpers used:** ${workerCount} من البوت الأساسي والفرعي`,
                    `**Kicked:** ${kickedIds.size}`,
                    `**Not kicked:** ${failed} (تعذر طردهم أو لم يعودوا في الرومات المحددة)`,
                    `**Remaining after check:** ${remainingBots.size}`,
                    remainingSummary ? `**Still in scanned rooms:**\n${remainingSummary}` : null,
                    '',
                    'تم فحص الرومات مرة أخرى بعد انتهاء الطرد. الطرد يزيل البوت من السيرفر، لكنه لا يمنعه من العودة بدعوة جديدة.',
                ].filter(Boolean).join('\n'));
            await panel.edit({ content: '', embeds: [result], components: [] }).catch(() => {});
            } catch (error) {
                console.error('[bots] bulk kick operation failed:', error?.message || error);
                await panel.edit({ content: 'حدث خطأ أثناء تنفيذ العملية. راجع سجل البوت؛ تم إيقاف العملية دون بدء عمليات إضافية.', embeds: [], components: [] }).catch(() => {});
            } finally {
                activeGuildOperations.delete(guildId);
                guildCooldownUntil.set(guildId, Date.now() + GUILD_OPERATION_COOLDOWN_MS);
            }
        });

        collector.on('end', (_, reason) => {
            if (!['confirmed', 'cancelled', 'busy', 'cooldown'].includes(reason)) {
                panel.edit({ content: 'انتهت مهلة التأكيد؛ لم يُطرد أي بوت.', embeds: [], components: [] }).catch(() => {});
            }
        });
    },
};
