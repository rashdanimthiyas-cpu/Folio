import 'dotenv/config';
import express from 'express';
import { ActivityType, Client, EmbedBuilder, GatewayIntentBits } from 'discord.js';

const PREFIX = process.env.PREFIX || '!';
const WORKER_URL = process.env.CLOUDFLARE_WORKER_URL;
const SYNC_SECRET = process.env.VC_SYNC_SECRET;

// Tiny HTTP server so free hosts (Render / Koyeb + UptimeRobot) keep it alive with zero credit card
const app = express();
app.get('/', (_req, res) => res.send('StudyDesk Gateway Bot is awake (Status: Idle)!'));
app.listen(process.env.PORT || 3000, () => console.log('Keep-alive web server listening'));

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
    GatewayIntentBits.GuildVoiceStates,
  ],
  presence: {
    status: 'idle',
    activities: [{ name: `${PREFIX}help | /activity`, type: ActivityType.Watching }],
  },
});

function enforceIdlePresence() {
  if (!client.user) return;
  client.user.setStatus('idle');
  client.user.setPresence({
    status: 'idle',
    activities: [{ name: `${PREFIX}help | /activity`, type: ActivityType.Watching }],
  });
}

client.once('ready', () => {
  enforceIdlePresence();
  setInterval(enforceIdlePresence, 15 * 60 * 1000);
  console.log(`Logged in as ${client.user.tag} — always IDLE & prefix commands primed!`);
});
client.on('shardReady', enforceIdlePresence);
client.on('shardResume', enforceIdlePresence);

// In-memory hot cache so prefix commands respond in <5ms while syncing asynchronously
const studentCache = new Map();

function syncWorkerAsync(payload) {
  if (!WORKER_URL || !SYNC_SECRET) return;
  fetch(`${WORKER_URL}/api/vc-sync`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-sync-secret': SYNC_SECRET },
    body: JSON.stringify(payload),
  }).catch(() => {});
}

function smartCalc(expr) {
  const normalized = String(expr || '')
    .toLowerCase()
    .replace(/(\d+(?:\.\d+)?)\s*%\s*of\s*(\d+(?:\.\d+)?)/g, '(($1/100)*$2)')
    .replace(/\bpi\b/g, 'Math.PI')
    .replace(/\be\b/g, 'Math.E')
    .replace(/\bsqrt\s*\(/g, 'Math.sqrt(')
    .replace(/\babs\s*\(/g, 'Math.abs(')
    .replace(/\^/g, '**');
  const stripped = normalized.replace(/Math\.(PI|E|sqrt|abs)/g, '');
  if (!normalized.trim() || /[^0-9+\-*/().%\s*]/.test(stripped)) return null;
  try {
    const val = Function(`"use strict"; return (${normalized})`)();
    return typeof val === 'number' && Number.isFinite(val) ? Number(val.toFixed(6)) : null;
  } catch {
    return null;
  }
}

const GPA_MAP = { 'A+': 4.0, A: 4.0, 'A-': 3.7, 'B+': 3.3, B: 3.0, 'B-': 2.7, 'C+': 2.3, C: 2.0, 'C-': 1.7, 'D+': 1.3, D: 1.0, F: 0.0 };
function smartGpa(raw) {
  let pts = 0, credits = 0;
  for (const part of String(raw || '').split(',')) {
    const [g, c] = part.trim().split(':');
    const token = (g || '').trim().toUpperCase();
    let gp = GPA_MAP[token];
    if (gp === undefined) {
      const pct = Number(token.replace('%', ''));
      if (Number.isFinite(pct) && pct >= 0 && pct <= 105) {
        gp = pct >= 93 ? 4.0 : pct >= 90 ? 3.7 : pct >= 87 ? 3.3 : pct >= 83 ? 3.0 : pct >= 80 ? 2.7 : pct >= 75 ? 2.3 : pct >= 70 ? 2.0 : pct >= 60 ? 1.0 : 0.0;
      }
    }
    const cr = c ? Number(c) : 3;
    if (gp !== undefined && cr > 0) { pts += gp * cr; credits += cr; }
  }
  return credits > 0 ? `${(pts / credits).toFixed(2)} / 4.00 (${credits} credits)` : null;
}

const QUOTES = [
  'Small daily focus blocks beat midnight cramming.',
  'Open page one and work for 10 minutes—momentum follows.',
  'Your future self is cheering for this study session.',
  'Progress beats perfection every single night.',
];

const EIGHT_BALL = [
  'Signs point to yes—after one more Pomodoro!',
  'Definitely! Keep up the focus streak.',
  'Ask again after a 5-minute water break.',
  '100% locked in—you got this.',
];

const HELP_INDEX = {
  room: `\`${PREFIX}room <cafe|library|dorm|greenhouse>\` — Switch live Classroom Activity theme from chat!`,
  goal: `\`${PREFIX}goal <text>\` — Update the live Classroom Whiteboard banner.`,
  status: `\`${PREFIX}status <focusing|break|quiz|afk> [subject]\` — Update your cartoon desk live.`,
  study: `\`${PREFIX}study <subject> [minutes]\` — Log your study focus & update your desk.`,
  pomo: `\`${PREFIX}pomo [15|25|50]\` — Start a synced Pomodoro sprint with end-of-session ping.`,
  calc: `\`${PREFIX}calc sqrt(144) + 15% of 200\` — Instant scientific & percentage math.`,
  gpa: `\`${PREFIX}gpa A:4,B+:3\` or \`${PREFIX}gpa 94,88,91\` — Smart GPA calculator.`,
  poll: `\`${PREFIX}poll <question>\` — Reaction poll with 👍 / 👎.`,
  kudos: `\`${PREFIX}kudos @user\` — Cheer on a classmate (+15 XP).`,
};

// O(1) Fast Command Router Map
const prefixCommands = new Map([
  ['help', async (message, args) => {
    const target = (args[0] || '').toLowerCase().replace(PREFIX, '');
    if (target && HELP_INDEX[target]) {
      return message.reply({ embeds: [new EmbedBuilder().setColor(0x4f46e5).setTitle(`Smart Help — ${PREFIX}${target}`).setDescription(HELP_INDEX[target])] });
    }
    const embed = new EmbedBuilder()
      .setColor(0x4f46e5)
      .setTitle('StudyDesk — Fast Smart Commands (Idle Mode)')
      .setDescription([
        `**Classroom Activity Controls:** \`${PREFIX}room\`, \`${PREFIX}goal\`, \`${PREFIX}status\`, \`${PREFIX}kudos\``,
        `**Fast Study Tools:** \`${PREFIX}study\`, \`${PREFIX}pomo\`, \`${PREFIX}calc\`, \`${PREFIX}gpa\`, \`${PREFIX}poll\``,
        `**Break & Fun:** \`${PREFIX}quote\`, \`${PREFIX}8ball\`, \`${PREFIX}rps\`, \`${PREFIX}coin\`, \`${PREFIX}roll\``,
        `Tip: Run \`${PREFIX}help <command>\` for examples, or open **/activity** in VC!`,
      ].join('\n'));
    return message.reply({ embeds: [embed] });
  }],
  ['room', async (message, args) => {
    const theme = (args[0] || '').toLowerCase();
    const valid = ['cafe', 'library', 'dorm', 'greenhouse'];
    if (!valid.includes(theme)) return message.reply(`Pick a room theme: \`${PREFIX}room cafe | library | dorm | greenhouse\``);
    const vcId = message.member?.voice?.channelId || message.channel.id;
    syncWorkerAsync({ guildId: message.guildId, channelId: vcId, action: 'control', theme });
    return message.reply(`🏫 Switched Classroom Activity room to **${theme}**!`);
  }],
  ['goal', async (message, args) => {
    const goal = args.join(' ').trim();
    if (!goal) return message.reply(`Usage: \`${PREFIX}goal Finish Chapter 4 before 10 PM\``);
    const vcId = message.member?.voice?.channelId || message.channel.id;
    syncWorkerAsync({ guildId: message.guildId, channelId: vcId, action: 'control', goal });
    return message.reply(`📋 Updated Whiteboard Goal: **${goal}**`);
  }],
  ['status', async (message, args) => {
    const state = ['focusing', 'break', 'quiz', 'afk'].includes((args[0] || '').toLowerCase()) ? args[0].toLowerCase() : 'focusing';
    const subject = args.slice(1).join(' ') || undefined;
    const vcId = message.member?.voice?.channelId || message.channel.id;
    syncWorkerAsync({
      guildId: message.guildId,
      channelId: vcId,
      action: 'update',
      student: {
        id: message.author.id,
        name: message.member?.displayName || message.author.username,
        discordHandle: '@' + message.author.username,
        avatarUrl: message.author.displayAvatarURL({ extension: 'png', size: 128 }),
        state,
        ...(subject ? { subject } : {}),
      },
    });
    return message.reply(`🪑 Desk status set to **${state}**${subject ? ` (**${subject}**)` : ''}!`);
  }],
  ['study', async (message, args) => {
    const subject = args.join(' ') || 'General Study';
    const prev = studentCache.get(message.author.id) || { xp: 120 };
    prev.xp += 25;
    prev.subject = subject;
    studentCache.set(message.author.id, prev);
    const vcId = message.member?.voice?.channelId || message.channel.id;
    syncWorkerAsync({
      guildId: message.guildId,
      channelId: vcId,
      action: 'update',
      student: {
        id: message.author.id,
        name: message.member?.displayName || message.author.username,
        discordHandle: '@' + message.author.username,
        avatarUrl: message.author.displayAvatarURL({ extension: 'png', size: 128 }),
        subject,
        state: 'focusing',
        xp: prev.xp,
      },
    });
    return message.reply(`📚 **${message.member?.displayName || message.author.username}** locked in for **${subject}** (+25 XP)!`);
  }],
  ['pomo', async (message, args) => {
    const mins = Math.min(90, Math.max(5, Number(args[0]) || 25));
    const vcId = message.member?.voice?.channelId || message.channel.id;
    syncWorkerAsync({ guildId: message.guildId, channelId: vcId, action: 'control', pomoMinutes: mins });
    await message.reply(`⏱️ Started a **${mins}-minute** Pomodoro sprint (synced with Classroom Activity)!`);
    setTimeout(() => {
      message.channel.send(`🔔 Time is up <@${message.author.id}>! Take a 5-minute stretch & hydrate.`).catch(() => {});
    }, mins * 60 * 1000);
  }],
  ['calc', async (message, args) => {
    const result = smartCalc(args.join(' '));
    return message.reply(result !== null ? `🧮 Result: **${result}**` : `Try \`${PREFIX}calc sqrt(144) + 15% of 200\``);
  }],
  ['gpa', async (message, args) => {
    const out = smartGpa(args.join(' '));
    return message.reply(out ? `🎓 **GPA:** ${out}` : `Try \`${PREFIX}gpa A:4,B+:3\` or \`${PREFIX}gpa 94,88,91\``);
  }],
  ['poll', async (message, args) => {
    const question = args.join(' ') || '25/5 Pomodoro or 50/10?';
    const pollMsg = await message.reply(`📊 **Study Poll:** ${question}`);
    await pollMsg.react('👍');
    await pollMsg.react('👎');
  }],
  ['kudos', async (message) => {
    const target = message.mentions.users.first();
    if (!target || target.id === message.author.id) return message.reply(`Mention a classmate: \`${PREFIX}kudos @friend\``);
    return message.reply(`💛 **${message.author.username}** sent Kudos (+15 XP) to <@${target.id}>!`);
  }],
  ['8ball', async (message) => message.reply(`🎱 ${EIGHT_BALL[Math.floor(Math.random() * EIGHT_BALL.length)]}`)],
  ['quote', async (message) => message.reply(`✨ ${QUOTES[Math.floor(Math.random() * QUOTES.length)]}`)],
  ['coin', async (message) => message.reply(Math.random() < 0.5 ? '🪙 **Heads!**' : '🪙 **Tails!**')],
  ['roll', async (message, args) => {
    const max = Math.max(2, Number(args[0]) || 6);
    return message.reply(`🎲 Rolled **${Math.floor(Math.random() * max) + 1}** (1-${max})`);
  }],
  ['rps', async (message, args) => {
    const choices = ['rock', 'paper', 'scissors'];
    const pick = (args[0] || '').toLowerCase();
    if (!choices.includes(pick)) return message.reply(`Pick \`${PREFIX}rps rock\`, \`paper\`, or \`scissors\`!`);
    const botPick = choices[Math.floor(Math.random() * 3)];
    const win = (pick === 'rock' && botPick === 'scissors') || (pick === 'paper' && botPick === 'rock') || (pick === 'scissors' && botPick === 'paper');
    const outcome = pick === botPick ? 'Tie!' : win ? 'You win!' : 'Bot wins!';
    return message.reply(`You: **${pick}** · Bot: **${botPick}** — **${outcome}**`);
  }],
]);
prefixCommands.set('h', prefixCommands.get('help'));

// 1. Live Voice Channel -> Cartoon Desk Sync (includes real Discord avatar & handle)
client.on('voiceStateUpdate', async (oldState, newState) => {
  const member = newState.member || oldState.member;
  if (!member || member.user.bot) return;
  const channelId = newState.channelId || oldState.channelId;
  if (!channelId) return;

  const action = !newState.channelId ? 'leave' : !oldState.channelId ? 'join' : 'update';
  syncWorkerAsync({
    guildId: newState.guild.id,
    channelId,
    action,
    student: {
      id: member.id,
      name: member.displayName,
      discordHandle: '@' + member.user.username,
      avatarUrl: member.user.displayAvatarURL({ extension: 'png', size: 128 }),
      subject: studentCache.get(member.id)?.subject || 'VC Study Session',
      state: newState.selfDeaf ? 'afk' : 'focusing',
      isMicMuted: Boolean(newState.selfMute || newState.serverMute),
      lampOn: !newState.selfDeaf,
      xp: studentCache.get(member.id)?.xp || 120,
      avatar: {
        hairStyle: 'messy',
        hairColor: '#2B2118',
        skinTone: '#F4C7A1',
        hoodieColor: '#4F46E5',
        accessory: 'headphones',
        pet: 'cat',
        drink: 'matcha',
      },
    },
  });
});

// 2. Fast Prefix Commands & Natural Text Listeners
client.on('messageCreate', async (message) => {
  if (message.author.bot) return;
  const text = message.content.trim();

  if (text.startsWith(PREFIX)) {
    const args = text.slice(PREFIX.length).trim().split(/\s+/);
    const cmd = args.shift()?.toLowerCase();
    const handler = cmd ? prefixCommands.get(cmd) : undefined;
    if (handler) {
      await handler(message, args);
      return;
    }
  }

  const lower = text.toLowerCase();
  if (lower.includes('good luck on exam') || lower.includes('good luck everyone')) {
    await message.react('🍀');
    return message.reply('Sending good vibes to everyone studying tonight! Open `/activity` in VC to study together.');
  }
  if (lower === 'motivate me' || lower === 'i need motivation') {
    return message.reply(`**Study Boost:** ${QUOTES[Math.floor(Math.random() * QUOTES.length)]}`);
  }
  if (lower.startsWith('starting study')) {
    await message.react('📚');
    return message.reply(`Locked in! Try \`${PREFIX}pomo 25\` or open \`/activity\` to sit at your classroom desk.`);
  }
});

client.login(process.env.DISCORD_BOT_TOKEN);
