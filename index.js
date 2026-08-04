require('dotenv').config();
const fs = require('fs');
const path = require('path');
const http = require('http');

let pgClient = null;
const DATABASE_URL = process.env.DATABASE_URL || '';
if (DATABASE_URL) {
  try {
    const { Pool } = require('pg');
    pgClient = new Pool({
      connectionString: DATABASE_URL,
      ssl: DATABASE_URL.includes('sslmode=require') ? { rejectUnauthorized: false } : undefined,
    });
  } catch (err) {
    console.warn('Failed to initialize PostgreSQL:', err.message);
  }
}

const {
  Client,
  GatewayIntentBits,
  Partials,
  REST,
  Routes,
  SlashCommandBuilder,
  EmbedBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  StringSelectMenuBuilder,
  StringSelectMenuOptionBuilder,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  AttachmentBuilder,
  PermissionFlagsBits,
  ChannelType,
  OverwriteType,
} = require('discord.js');

// ---------------------------------------------------------------------------
// Config
// ---------------------------------------------------------------------------
const DISCORD_TOKEN = process.env.DISCORD_TOKEN;
const ALLOWED_GUILD_ID = process.env.ALLOWED_GUILD_ID || process.env.GUILD_ID || '';
const TICKET_CATEGORY_ID = process.env.TICKET_CATEGORY_ID || '';
const TICKET_PANEL_CHANNEL_ID = process.env.TICKET_PANEL_CHANNEL_ID || '';
const TRANSCRIPT_CHANNEL_ID = process.env.TRANSCRIPT_CHANNEL_ID || process.env.TICKET_LOG_CHANNEL_ID || '';

const SUPPORT_ROLE_ID = process.env.SUPPORT_ROLE_ID || '';
const SUPPLIER_ROLE_ID = process.env.SUPPLIER_ROLE_ID || '';
const FOUNDER_ROLE_ID = process.env.FOUNDER_ROLE_ID || '';

const STAFF_ROLE_IDS = [SUPPORT_ROLE_ID, SUPPLIER_ROLE_ID, FOUNDER_ROLE_ID].filter(Boolean);
const OPEN_PING_ROLE_IDS = STAFF_ROLE_IDS;
const CLOSE_ROLE_IDS = STAFF_ROLE_IDS;
const ACCEPT_ROLE_IDS = STAFF_ROLE_IDS;
const PAYMENT_ROLE_IDS = [SUPPORT_ROLE_ID, FOUNDER_ROLE_ID].filter(Boolean);

const CASHAPP_URL = process.env.CASHAPP_URL || 'https://cash.app/$ashyknees317';
const PAYPAL_URL = process.env.PAYPAL_URL || 'https://www.paypal.com/paypalme/shopdesirous';
const PAYPAL_SURCHARGE_PERCENT = Number(process.env.PAYPAL_SURCHARGE_PERCENT || 10);

const PRODUCTS = [
  { id: 'ui', name: 'UI Commission', baseUsd: 12, robux: 1500 },
  { id: 'build', name: 'Build Commission', baseUsd: 10, robux: 1200 },
  { id: 'web', name: 'Web Development', baseUsd: 25, robux: 3000 },
  { id: 'personal', name: 'Personal Commission (Contact Staff)', baseUsd: null, robux: null },
];

const PAYMENT_METHODS = [
  { id: 'cashapp', name: 'Cashapp', url: CASHAPP_URL, surcharge: 0, waitForSupport: false },
  { id: 'paypal', name: 'PayPal', url: PAYPAL_URL, surcharge: PAYPAL_SURCHARGE_PERCENT, waitForSupport: false },
  { id: 'stripe', name: 'Stripe', url: 'Wait for Support', surcharge: 0, waitForSupport: true },
];

const DATA_FILE = path.join(__dirname, 'data.json');
const STATE_KEY = 'ordering_state';
let db = { orders: {}, orderCounter: 0, orderPanel: {} };

// ---------------------------------------------------------------------------
// Persistence
// ---------------------------------------------------------------------------
async function ensureDbTable() {
  if (!pgClient) return;
  await pgClient.query('CREATE TABLE IF NOT EXISTS bot_state (key TEXT PRIMARY KEY, value JSONB NOT NULL)');
}

async function loadData() {
  try {
    if (pgClient) {
      await ensureDbTable();
      const result = await pgClient.query('SELECT value FROM bot_state WHERE key = $1', [STATE_KEY]);
      if (result.rows.length > 0) {
        const saved = result.rows[0].value;
        db = {
          orders: saved.orders || {},
          orderCounter: saved.orderCounter || 0,
          orderPanel: saved.orderPanel || {},
        };
      } else {
        db = { orders: {}, orderCounter: 0, orderPanel: {} };
      }
      return;
    }

    db = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
  } catch {
    db = { orders: {}, orderCounter: 0, orderPanel: {} };
  }
  db.orders = db.orders || {};
  db.orderCounter = db.orderCounter || 0;
  db.orderPanel = db.orderPanel || {};
}

async function saveData() {
  try {
    if (pgClient) {
      await ensureDbTable();
      await pgClient.query(
        'INSERT INTO bot_state (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = $2',
        [STATE_KEY, JSON.stringify(db)],
      );
      return;
    }

    fs.writeFileSync(DATA_FILE, JSON.stringify(db, null, 2));
  } catch (err) {
    console.error('Failed to save data:', err.message);
  }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
function inAllowedGuild(guildId) {
  if (!ALLOWED_GUILD_ID) return true;
  return guildId === ALLOWED_GUILD_ID;
}

function hasAnyRole(member, roleIds) {
  if (!member || !member.roles) return false;
  if (member.id === member.guild.ownerId) return true;
  return roleIds.some((id) => member.roles.cache.has(id));
}

function safeDefer(interaction, ephemeral = true) {
  return interaction.deferred || interaction.replied
    ? Promise.resolve()
    : interaction.deferReply({ ephemeral });
}

async function safeReply(interaction, payload, ephemeral = true) {
  try {
    if (interaction.replied || interaction.deferred) {
      return await interaction.followUp({ ...payload, ephemeral });
    }
    return await interaction.reply({ ...payload, ephemeral });
  } catch (err) {
    console.error('Reply error:', err.message);
  }
}

function formatMoney(amount) {
  return `$${Number(amount).toFixed(2)}`;
}

function getOrderTotal(order) {
  const product = PRODUCTS.find((p) => p.id === order.productId);
  const method = PAYMENT_METHODS.find((m) => m.id === order.paymentMethod);
  if (!product || !method || product.id === 'personal' || method.waitForSupport) return null;
  return product.baseUsd * (1 + method.surcharge / 100);
}

function getTotalText(order) {
  const total = getOrderTotal(order);
  if (total !== null) return formatMoney(total);
  const product = PRODUCTS.find((p) => p.id === order.productId);
  if (product && product.id === 'personal') return 'Contact staff';
  return '—';
}

function buildOrderPanel() {
  const embed = new EmbedBuilder()
    .setTitle('Roblox Commission Orders')
    .setDescription('Click the button below to create a new order ticket. A staff member will assist you shortly.')
    .setColor(0x5865f2);

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('order_create')
      .setLabel('Create Order')
      .setStyle(ButtonStyle.Success),
  );

  return { embeds: [embed], components: [row] };
}

async function ensureOrderPanel() {
  if (!TICKET_PANEL_CHANNEL_ID) return;
  try {
    const channel = await client.channels.fetch(TICKET_PANEL_CHANNEL_ID);
    if (!channel || channel.type !== ChannelType.GuildText) {
      console.warn('Order panel channel not found or not a text channel.');
      return;
    }

    const { messageId } = db.orderPanel || {};
    if (messageId) {
      try {
        const existing = await channel.messages.fetch(messageId);
        if (existing) {
          console.log(`Order panel already exists: ${messageId}`);
          return;
        }
      } catch {
        // message deleted or inaccessible; continue
      }
    }

    const messages = await channel.messages.fetch({ limit: 100 });
    const existing = messages.find(
      (m) => m.author.id === client.user.id && m.embeds[0]?.title === 'Roblox Commission Orders',
    );
    if (existing) {
      db.orderPanel = { channelId: channel.id, messageId: existing.id };
      await saveData();
      console.log(`Found existing order panel: ${existing.id}`);
      return;
    }

    const panel = buildOrderPanel();
    const sent = await channel.send(panel);
    db.orderPanel = { channelId: channel.id, messageId: sent.id };
    await saveData();
    console.log(`Sent order panel: ${sent.id}`);
  } catch (err) {
    console.error('Failed to ensure order panel:', err.message);
  }
}

function showOrderModal(interaction) {
  const modal = new ModalBuilder().setCustomId('order_create_modal').setTitle('Create Order');

  const usernameInput = new TextInputBuilder()
    .setCustomId('order_roblox_username')
    .setLabel('Roblox username')
    .setStyle(TextInputStyle.Short)
    .setRequired(true)
    .setMaxLength(32);

  const detailsInput = new TextInputBuilder()
    .setCustomId('order_details')
    .setLabel('What would you like to order?')
    .setStyle(TextInputStyle.Paragraph)
    .setRequired(true)
    .setMaxLength(2000);

  modal.addComponents(
    new ActionRowBuilder().addComponents(usernameInput),
    new ActionRowBuilder().addComponents(detailsInput),
  );

  return interaction.showModal(modal);
}

function buildOrderEmbed(order) {
  const product = PRODUCTS.find((p) => p.id === order.productId);
  const method = PAYMENT_METHODS.find((m) => m.id === order.paymentMethod);

  const fields = [
    { name: 'Ticket type', value: 'Order', inline: true },
    { name: 'Roblox username', value: order.robloxUsername, inline: true },
    { name: 'Opened by', value: `<@${order.openerId}>`, inline: true },
  ];

  if (product) {
    fields.push({ name: 'Product', value: product.name, inline: true });
  }
  if (order.claimedBy) {
    fields.push({ name: 'Claimed by', value: `<@${order.claimedBy}>`, inline: true });
  }
  if (method && product && product.id !== 'personal') {
    fields.push({ name: 'Payment method', value: method.name, inline: true });
  }

  const total = getOrderTotal(order);
  if (total !== null) {
    fields.push({ name: 'Total', value: formatMoney(total), inline: true });
  }

  let status = 'Awaiting product selection';
  if (order.paid) {
    status = 'Paid — awaiting completion';
  } else if (order.claimedBy) {
    status = 'Awaiting payment';
  } else if (product) {
    status = product.id === 'personal' ? 'Staff will contact you' : 'Awaiting staff acceptance';
  }
  fields.push({ name: 'Status', value: status, inline: true });
  fields.push({ name: 'Details', value: order.details.slice(0, 1024) });

  const color = order.paid ? 0x57f287 : order.claimedBy ? 0xfee75c : 0x5865f2;

  return new EmbedBuilder()
    .setTitle(`Order #${order.number}`)
    .setColor(color)
    .addFields(fields)
    .setTimestamp(new Date(order.createdAt));
}

async function sendProductSelection(channel) {
  const row = new ActionRowBuilder().addComponents(
    new StringSelectMenuBuilder()
      .setCustomId('order_product_select')
      .setPlaceholder('Select a product...')
      .addOptions(
        new StringSelectMenuOptionBuilder()
          .setLabel('UI Commission')
          .setDescription('$12 / R$1,500')
          .setValue('ui'),
        new StringSelectMenuOptionBuilder()
          .setLabel('Build Commission')
          .setDescription('$10 / R$1,200')
          .setValue('build'),
        new StringSelectMenuOptionBuilder()
          .setLabel('Web Development')
          .setDescription('$25 / R$3,000')
          .setValue('web'),
        new StringSelectMenuOptionBuilder()
          .setLabel('Personal Commission (Contact Staff)')
          .setDescription('A staff member will contact you')
          .setValue('personal'),
      ),
  );

  await channel.send({
    content: 'Please select the product you would like to order:',
    components: [row],
  });
}

async function sendPaymentMethodSelection(channel) {
  const row = new ActionRowBuilder().addComponents(
    new StringSelectMenuBuilder()
      .setCustomId('order_payment_select')
      .setPlaceholder('Select a payment method...')
      .addOptions(
        new StringSelectMenuOptionBuilder()
          .setLabel('Cashapp')
          .setDescription('No extra fee')
          .setValue('cashapp'),
        new StringSelectMenuOptionBuilder()
          .setLabel('PayPal')
          .setDescription(`+${PAYPAL_SURCHARGE_PERCENT}% surcharge`)
          .setValue('paypal'),
        new StringSelectMenuOptionBuilder()
          .setLabel('Stripe')
          .setDescription('Wait for support')
          .setValue('stripe'),
      ),
  );

  await channel.send({
    content: 'Your order has been accepted! Please select a payment method using the dropdown menu below!',
    components: [row],
  });
}

async function sendPaymentInfo(channel, order, method) {
  const product = PRODUCTS.find((p) => p.id === order.productId);
  const base = product ? product.baseUsd : 0;
  const surchargeAmount = base * (method.surcharge / 100);
  const final = base + surchargeAmount;

  const embed = new EmbedBuilder()
    .setTitle('Payment Information')
    .setColor(0x5865f2)
    .addFields(
      { name: 'Method', value: method.name, inline: true },
      { name: 'Send to', value: method.url, inline: true },
      { name: 'Base total', value: formatMoney(base), inline: true },
      { name: 'Surcharge', value: method.surcharge > 0 ? `+${method.surcharge}% (${method.name})` : '$0.00', inline: true },
      { name: 'Final total', value: formatMoney(final), inline: true },
    )
    .setDescription(
      'Send via Family and Friends ONLY from BALANCE in USD with NO NOTES and SEND UNCROPPED SCREENSHOT WHEN DONE',
    );

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('order_paid').setLabel("I've Paid!").setStyle(ButtonStyle.Success).setEmoji('❗'),
    new ButtonBuilder().setCustomId('order_wait_for_support').setLabel('Wait for Support').setStyle(ButtonStyle.Secondary),
  );

  await channel.send({ embeds: [embed], components: [row] });
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

async function buildTranscriptHtml(channel, order, reason, closerTag) {
  const messages = await channel.messages.fetch({ limit: 100 });
  const sorted = Array.from(messages.values()).sort((a, b) => a.createdTimestamp - b.createdTimestamp);

  let messageHtml = '';
  for (const msg of sorted) {
    const timestamp = new Date(msg.createdTimestamp).toISOString();
    const author = msg.author ? `${msg.author.tag} (${msg.author.id})` : 'Unknown';

    let content = escapeHtml(msg.content) || '<em>No text content</em>';
    if (msg.attachments.size > 0) {
      const attachmentLinks = Array.from(msg.attachments.values())
        .map((a) => `<a href="${escapeHtml(a.url)}">${escapeHtml(a.name || 'file')}</a>`)
        .join(', ');
      content += `<br><span class="attachments">Attachments: ${attachmentLinks}</span>`;
    }
    if (msg.embeds && msg.embeds.length > 0) {
      const embedParts = msg.embeds
        .map((e) => {
          const parts = [];
          if (e.title) parts.push(escapeHtml(e.title));
          if (e.description) parts.push(escapeHtml(e.description));
          if (e.fields) {
            e.fields.forEach((f) => parts.push(`${escapeHtml(f.name)}: ${escapeHtml(f.value)}`));
          }
          return parts.join(' | ');
        })
        .filter(Boolean)
        .join(' | ');
      if (embedParts) {
        content += `<br><span class="embeds">Embed: ${embedParts}</span>`;
      }
    }

    messageHtml += `
      <div class="message">
        <span class="ts">[${timestamp}]</span>
        <span class="author">${escapeHtml(author)}:</span>
        <span class="content">${content}</span>
      </div>`;
  }

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Transcript - ${escapeHtml(channel.name)}</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; background: #36393f; color: #dcddde; padding: 20px; margin: 0; }
    .header { background: #2f3136; padding: 16px; border-radius: 8px; margin-bottom: 20px; border-left: 4px solid #5865f2; }
    .header h2 { margin: 0 0 10px; color: #ffffff; }
    .header p { margin: 4px 0; }
    .message { background: #2f3136; padding: 10px; border-radius: 6px; margin-bottom: 8px; }
    .ts { color: #72767d; font-size: 0.85em; margin-right: 8px; }
    .author { color: #7289da; font-weight: 700; margin-right: 8px; }
    .content { white-space: pre-wrap; word-break: break-word; }
    .attachments, .embeds { color: #b9bbbe; font-size: 0.9em; display: block; margin-top: 4px; }
    a { color: #00aff4; }
  </style>
</head>
<body>
  <div class="header">
    <h2>Order #${order.number} Transcript</h2>
    <p><strong>Ticket type:</strong> Order</p>
    <p><strong>Opened by:</strong> ${escapeHtml(order.openerTag)} (${order.openerId})</p>
    <p><strong>Claimed by:</strong> ${order.claimedBy ? order.claimedBy : '—'}</p>
    <p><strong>Closed by:</strong> ${escapeHtml(closerTag)}</p>
    <p><strong>Total:</strong> ${getTotalText(order)}</p>
    <p><strong>Reason:</strong> ${escapeHtml(reason)}</p>
  </div>
  <div id="messages">${messageHtml}</div>
</body>
</html>`;
}

async function closeOrder(interaction, reason) {
  const channel = interaction.channel;
  const order = db.orders[channel.id];
  if (!order) throw new Error('Order not found');

  const html = await buildTranscriptHtml(channel, order, reason, interaction.user.tag);
  const fileName = `${channel.name}.html`;
  const fileBuffer = Buffer.from(html, 'utf-8');

  if (TRANSCRIPT_CHANNEL_ID) {
    try {
      const logChannel = await client.channels.fetch(TRANSCRIPT_CHANNEL_ID);
      if (logChannel && logChannel.type === ChannelType.GuildText) {
        const logEmbed = new EmbedBuilder()
          .setTitle('Ticket Transcript')
          .setColor(0x5865f2)
          .addFields(
            { name: 'Ticket type', value: 'Order', inline: true },
            { name: 'Opened by', value: `<@${order.openerId}>`, inline: true },
            { name: 'Claimed by', value: order.claimedBy ? `<@${order.claimedBy}>` : '—', inline: true },
            { name: 'Closed by', value: `${interaction.user}`, inline: true },
            { name: 'Total', value: getTotalText(order), inline: true },
            { name: 'Reason', value: reason.slice(0, 1024) },
          )
          .setFooter({ text: `Ticket #${order.number} • ${new Date().toLocaleString()}` })
          .setTimestamp();
        const attachment = new AttachmentBuilder(fileBuffer, { name: fileName });
        await logChannel.send({ embeds: [logEmbed], files: [attachment] });
      }
    } catch (err) {
      console.error('Failed to send transcript log:', err.message);
    }
  }

  try {
    const user = await client.users.fetch(order.openerId);
    const dmAttachment = new AttachmentBuilder(fileBuffer, { name: fileName });
    await user.send({
      content: `Your order ticket in **${interaction.guild.name}** has been closed.\n**Reason:** ${reason}`,
      files: [dmAttachment],
    });
  } catch (err) {
    console.error('Failed to DM order transcript:', err.message);
  }

  delete db.orders[channel.id];
  await saveData();

  try {
    await channel.delete(`Order closed by ${interaction.user.tag}`);
  } catch (err) {
    console.error('Failed to delete order channel:', err.message);
    throw err;
  }
}

// ---------------------------------------------------------------------------
// Discord client
// ---------------------------------------------------------------------------
const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMembers,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.DirectMessages,
    GatewayIntentBits.MessageContent,
  ],
  partials: [Partials.Channel],
});

// ---------------------------------------------------------------------------
// Slash command definitions
// ---------------------------------------------------------------------------
const commands = [
  new SlashCommandBuilder()
    .setName('orderpanel')
    .setDescription('Post the order creation panel (staff only).'),
  new SlashCommandBuilder()
    .setName('payment')
    .setDescription('Reshow the payment information for this order (support staff).')
    .addStringOption((opt) =>
      opt
        .setName('method')
        .setDescription('Payment method to display')
        .setRequired(false)
        .addChoices(
          { name: 'Cashapp', value: 'cashapp' },
          { name: 'PayPal', value: 'paypal' },
          { name: 'Stripe', value: 'stripe' },
        ),
    ),
  new SlashCommandBuilder().setName('close').setDescription('Close this order ticket (staff only).'),
].map((cmd) => cmd.toJSON());

// ---------------------------------------------------------------------------
// Ready
// ---------------------------------------------------------------------------
client.once('ready', async () => {
  console.log(`Logged in as ${client.user.tag}`);

  if (ALLOWED_GUILD_ID) {
    try {
      const rest = new REST({ version: '10' }).setToken(DISCORD_TOKEN);
      await rest.put(Routes.applicationGuildCommands(client.user.id, ALLOWED_GUILD_ID), {
        body: commands,
      });
      console.log('Registered slash commands for the allowed guild.');
    } catch (err) {
      console.error('Failed to register slash commands:', err.message);
    }
  } else {
    console.warn('ALLOWED_GUILD_ID is not set; slash commands were not registered.');
  }

  await ensureOrderPanel();
});

// ---------------------------------------------------------------------------
// Interaction handler
// ---------------------------------------------------------------------------
client.on('interactionCreate', async (interaction) => {
  try {
    if (interaction.isChatInputCommand()) {
      await handleSlashCommand(interaction);
    } else if (interaction.isButton()) {
      await handleButton(interaction);
    } else if (interaction.isStringSelectMenu()) {
      await handleSelectMenu(interaction);
    } else if (interaction.isModalSubmit()) {
      await handleModal(interaction);
    }
  } catch (err) {
    console.error('Interaction error:', err);
  }
});

async function handleSlashCommand(interaction) {
  if (!interaction.inGuild()) {
    return safeReply(interaction, { content: 'Commands can only be used in a server.' });
  }
  if (!inAllowedGuild(interaction.guildId)) {
    return safeReply(interaction, { content: 'This bot is restricted to the configured server.' });
  }

  const { commandName } = interaction;
  const member = interaction.member;
  const guild = interaction.guild;

  switch (commandName) {
    case 'orderpanel': {
      if (!hasAnyRole(member, STAFF_ROLE_IDS)) {
        return safeReply(interaction, { content: 'You do not have permission to use this command.' });
      }
      if (interaction.channel.type !== ChannelType.GuildText) {
        return safeReply(interaction, { content: 'This command can only be used in a text channel.' });
      }
      await interaction.channel.send(buildOrderPanel());
      return safeReply(interaction, { content: 'Order panel posted.' });
    }

    case 'payment': {
      if (!hasAnyRole(member, PAYMENT_ROLE_IDS)) {
        return safeReply(interaction, { content: 'You do not have permission to use this command.' });
      }
      const order = db.orders[interaction.channelId];
      if (!order) {
        return safeReply(interaction, { content: 'This is not an active order ticket.' });
      }
      const product = PRODUCTS.find((p) => p.id === order.productId);
      if (!product || product.id === 'personal') {
        return safeReply(interaction, { content: 'This order does not require payment.' });
      }

      const methodInput = interaction.options.getString('method');
      if (methodInput) {
        const method = PAYMENT_METHODS.find((m) => m.id === methodInput);
        if (method) {
          order.paymentMethod = method.id;
          await saveData();
        }
      }

      if (order.paymentMethod) {
        const method = PAYMENT_METHODS.find((m) => m.id === order.paymentMethod);
        if (method) {
          if (method.waitForSupport) {
            return safeReply(interaction, {
              content: 'This order is set to wait for support. Use `/payment method:cashapp` or `/payment method:paypal` to show a payable method.',
            });
          }
          await sendPaymentInfo(interaction.channel, order, method);
          return safeReply(interaction, { content: 'Payment information resent.' });
        }
      }

      // No payment method selected yet; send the selection dropdown
      const row = new ActionRowBuilder().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId('order_payment_select')
          .setPlaceholder('Select a payment method...')
          .addOptions(
            PAYMENT_METHODS.map((m) =>
              new StringSelectMenuOptionBuilder()
                .setLabel(m.name)
                .setDescription(m.surcharge > 0 ? `+${m.surcharge}% surcharge` : m.waitForSupport ? 'Wait for support' : 'No extra fee')
                .setValue(m.id),
            ),
          ),
      );
      await interaction.channel.send({
        content: 'Your order has been accepted! Please select a payment method using the dropdown menu below!',
        components: [row],
      });
      return safeReply(interaction, { content: 'Payment method selection sent.' });
    }

    case 'close': {
      if (!hasAnyRole(member, CLOSE_ROLE_IDS)) {
        return safeReply(interaction, { content: 'You do not have permission to close this order.' });
      }
      const order = db.orders[interaction.channelId];
      if (!order) {
        return safeReply(interaction, { content: 'This is not an active order ticket.' });
      }

      const modal = new ModalBuilder().setCustomId('order_close_modal').setTitle('Close Order');
      const reasonInput = new TextInputBuilder()
        .setCustomId('close_reason')
        .setLabel('Reason for closing')
        .setStyle(TextInputStyle.Paragraph)
        .setRequired(true)
        .setMaxLength(1000);
      modal.addComponents(new ActionRowBuilder().addComponents(reasonInput));

      return interaction.showModal(modal);
    }

    default:
      return safeReply(interaction, { content: 'Unknown command.' });
  }
}

async function handleButton(interaction) {
  const { customId } = interaction;

  if (customId === 'order_create') {
    return showOrderModal(interaction).catch((err) => {
      console.error('Failed to show order modal:', err.message);
      return safeReply(interaction, { content: 'Could not open the order form.' });
    });
  }

  if (customId === 'order_accept') {
    const order = db.orders[interaction.channelId];
    if (!order) {
      return safeReply(interaction, { content: 'This is not an active order ticket.' });
    }
    if (!hasAnyRole(interaction.member, ACCEPT_ROLE_IDS)) {
      return safeReply(interaction, { content: 'You do not have permission to accept this order.' });
    }
    if (order.claimedBy) {
      return safeReply(interaction, { content: 'This order has already been accepted.' });
    }
    const product = PRODUCTS.find((p) => p.id === order.productId);
    if (!product || product.id === 'personal') {
      return safeReply(interaction, { content: 'No payable product has been selected.' });
    }

    await interaction.deferUpdate();

    order.claimedBy = interaction.user.id;
    await saveData();

    const ticketMessage = await interaction.channel.messages.fetch(order.messageId);
    await ticketMessage.edit({ embeds: [buildOrderEmbed(order)], components: [] });

    await sendPaymentMethodSelection(interaction.channel);
    return;
  }

  if (customId === 'order_paid') {
    const order = db.orders[interaction.channelId];
    if (!order) {
      return safeReply(interaction, { content: 'This is not an active order ticket.' });
    }
    if (order.paid) {
      return safeReply(interaction, { content: 'Payment has already been confirmed.' });
    }

    await interaction.deferUpdate();

    order.paid = true;
    await saveData();

    const disabledRow = new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId('order_paid')
        .setLabel("I've Paid!")
        .setStyle(ButtonStyle.Success)
        .setEmoji('❗')
        .setDisabled(true),
      new ButtonBuilder()
        .setCustomId('order_wait_for_support')
        .setLabel('Wait for Support')
        .setStyle(ButtonStyle.Secondary)
        .setDisabled(true),
    );
    await interaction.message.edit({ components: [disabledRow] });

    const supplierMention = SUPPLIER_ROLE_ID ? `<@&${SUPPLIER_ROLE_ID}>` : '';
    await interaction.channel.send({
      content: `${supplierMention} Payment has been confirmed for order #${order.number}. Please handle the order.`,
      allowedMentions: { parse: [], roles: SUPPLIER_ROLE_ID ? [SUPPLIER_ROLE_ID] : [] },
    });

    const ticketMessage = await interaction.channel.messages.fetch(order.messageId);
    await ticketMessage.edit({ embeds: [buildOrderEmbed(order)] });
    return;
  }

  if (customId === 'order_wait_for_support') {
    const order = db.orders[interaction.channelId];
    if (!order) {
      return safeReply(interaction, { content: 'This is not an active order ticket.' });
    }
    if (!SUPPORT_ROLE_ID) {
      return safeReply(interaction, { content: 'Support role is not configured.' });
    }

    await interaction.deferUpdate();

    const disabledRow = new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId('order_paid')
        .setLabel("I've Paid!")
        .setStyle(ButtonStyle.Success)
        .setEmoji('❗'),
      new ButtonBuilder()
        .setCustomId('order_wait_for_support')
        .setLabel('Wait for Support')
        .setStyle(ButtonStyle.Secondary)
        .setDisabled(true),
    );
    await interaction.message.edit({ components: [disabledRow] });

    await interaction.channel.send({
      content: `<@&${SUPPORT_ROLE_ID}> ${interaction.user} needs help with payment for order #${order.number}.`,
      allowedMentions: { parse: [], roles: [SUPPORT_ROLE_ID] },
    });
    return;
  }
}

async function handleSelectMenu(interaction) {
  if (interaction.customId === 'order_product_select') {
    const order = db.orders[interaction.channelId];
    if (!order) {
      return safeReply(interaction, { content: 'This is not an active order ticket.' });
    }

    const product = PRODUCTS.find((p) => p.id === interaction.values[0]);
    if (!product) return;

    order.productId = product.id;
    await saveData();

    await interaction.deferUpdate();

    const selectedEmbed = new EmbedBuilder()
      .setTitle('Product selected')
      .setDescription(
        `**${product.name}**\n${
          product.baseUsd
            ? `Base price: ${formatMoney(product.baseUsd)} / R$${product.robux.toLocaleString()}`
            : 'A staff member will contact you'
        }`,
      )
      .setColor(0x57f287);

    await interaction.message.edit({ content: null, embeds: [selectedEmbed], components: [] });

    const ticketMessage = await interaction.channel.messages.fetch(order.messageId);

    if (product.id === 'personal') {
      await ticketMessage.edit({ embeds: [buildOrderEmbed(order)], components: [] });
      await interaction.channel.send({
        content: `<@${order.openerId}> ${OPEN_PING_ROLE_IDS.map((id) => `<@&${id}>`).join(' ')} A personal commission has been selected. Please contact the customer.`,
        allowedMentions: { parse: [], users: [order.openerId], roles: OPEN_PING_ROLE_IDS },
      });
      return;
    }

    const acceptRow = new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId('order_accept').setLabel('Accept Order').setStyle(ButtonStyle.Success),
    );
    await ticketMessage.edit({ embeds: [buildOrderEmbed(order)], components: [acceptRow] });
    return;
  }

  if (interaction.customId === 'order_payment_select') {
    const order = db.orders[interaction.channelId];
    if (!order) {
      return safeReply(interaction, { content: 'This is not an active order ticket.' });
    }

    const method = PAYMENT_METHODS.find((m) => m.id === interaction.values[0]);
    if (!method) return;

    order.paymentMethod = method.id;
    await saveData();

    await interaction.deferUpdate();

    const selectedEmbed = new EmbedBuilder()
      .setTitle('Payment method selected')
      .setDescription(`**${method.name}**`)
      .setColor(0x5865f2);
    await interaction.message.edit({ content: null, embeds: [selectedEmbed], components: [] });

    const ticketMessage = await interaction.channel.messages.fetch(order.messageId);
    await ticketMessage.edit({ embeds: [buildOrderEmbed(order)] });

    if (method.waitForSupport) {
      const waitRow = new ActionRowBuilder().addComponents(
        new ButtonBuilder()
          .setCustomId('order_wait_for_support')
          .setLabel('Wait for Support')
          .setStyle(ButtonStyle.Secondary),
      );
      await interaction.channel.send({
        content: `<@${order.openerId}> ${
          SUPPORT_ROLE_ID ? `<@&${SUPPORT_ROLE_ID}>` : ''
        } Stripe payment requires assistance. Please wait for a support member.`,
        components: [waitRow],
        allowedMentions: { parse: [], users: [order.openerId], roles: SUPPORT_ROLE_ID ? [SUPPORT_ROLE_ID] : [] },
      });
      return;
    }

    await sendPaymentInfo(interaction.channel, order, method);
  }
}

async function handleModal(interaction) {
  if (interaction.customId === 'order_create_modal') {
    const username = interaction.fields.getTextInputValue('order_roblox_username').trim();
    const details = interaction.fields.getTextInputValue('order_details').trim();

    if (!username) {
      return safeReply(interaction, { content: 'Roblox username is required.' });
    }

    await safeDefer(interaction, true);

    const guild = interaction.guild;
    const user = interaction.user;
    const number = ++db.orderCounter;
    const safeName = username.replace(/[^a-z0-9-]/gi, '').toLowerCase().slice(0, 20) || 'user';
    const channelName = `order-${safeName}-${number}`.slice(0, 100);

    const permissionOverwrites = [
      { id: guild.id, type: OverwriteType.Role, deny: [PermissionFlagsBits.ViewChannel] },
      {
        id: user.id,
        type: OverwriteType.Member,
        allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages],
      },
    ];
    for (const roleId of STAFF_ROLE_IDS) {
      permissionOverwrites.push({
        id: roleId,
        type: OverwriteType.Role,
        allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages],
      });
    }

    const channelProps = {
      name: channelName,
      type: ChannelType.GuildText,
      permissionOverwrites,
      reason: `Order ticket created by ${user.tag}`,
    };

    let orderChannel;
    let parentError = null;
    if (TICKET_CATEGORY_ID) {
      try {
        orderChannel = await guild.channels.create({
          ...channelProps,
          parent: TICKET_CATEGORY_ID,
        });
      } catch (err) {
        parentError = err;
        console.warn(`Order creation under category ${TICKET_CATEGORY_ID} failed:`, err.message);
      }
    }

    if (!orderChannel) {
      try {
        orderChannel = await guild.channels.create(channelProps);
      } catch (err) {
        console.error('Order creation error (no parent):', err.message, err.stack);
        if (parentError) {
          console.error('Original category error:', parentError.message, parentError.stack);
        }
        return interaction.editReply({
          content: `Failed to create order channel. Discord error: \`${err.message || err}\``,
        });
      }
    }

    const order = {
      openerId: user.id,
      openerTag: user.tag,
      channelId: orderChannel.id,
      number,
      robloxUsername: username,
      details,
      productId: null,
      paymentMethod: null,
      claimedBy: null,
      paid: false,
      createdAt: Date.now(),
    };

    const orderEmbed = buildOrderEmbed(order);
    const mentionParts = [user.toString(), ...OPEN_PING_ROLE_IDS.map((id) => `<@&${id}>`)];
    const orderMessage = await orderChannel.send({
      content: mentionParts.join(' '),
      embeds: [orderEmbed],
      allowedMentions: { parse: [], users: [user.id], roles: OPEN_PING_ROLE_IDS },
    });

    order.messageId = orderMessage.id;
    db.orders[orderChannel.id] = order;
    await saveData();

    await sendProductSelection(orderChannel);

    return interaction.editReply({ content: `Order created: ${orderChannel}` });
  }

  if (interaction.customId === 'order_close_modal') {
    const reason = interaction.fields.getTextInputValue('close_reason').trim();
    if (!reason) {
      return safeReply(interaction, { content: 'A close reason is required.' });
    }

    await safeDefer(interaction, true);

    try {
      await closeOrder(interaction, reason);
      return interaction.editReply({ content: 'Order closed.' });
    } catch (err) {
      console.error('Failed to close order:', err);
      return interaction.editReply({ content: `Failed to close order: \`${err.message || err}\`` });
    }
  }
}

// ---------------------------------------------------------------------------
// Startup
// ---------------------------------------------------------------------------
(async () => {
  if (!DISCORD_TOKEN) {
    console.error('DISCORD_TOKEN is missing. Set it in your .env file or environment.');
    process.exit(1);
  }

  await loadData();

  client.login(DISCORD_TOKEN);

  const port = process.env.PORT || 3000;
  http
    .createServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end('OrderingBot is running');
    })
    .listen(port, () => console.log(`Health server listening on port ${port}`));
})();
