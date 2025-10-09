// ===== Discord Points Bot by Fame =====

const {
  Client,
  GatewayIntentBits,
  Partials,
  EmbedBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  StringSelectMenuBuilder,
} = require("discord.js");
const fs = require("fs");

// Load or create points file
const POINTS_FILE = "./points.json";
let points = {};
if (fs.existsSync(POINTS_FILE)) {
  points = JSON.parse(fs.readFileSync(POINTS_FILE));
}

// Function to save points
function savePoints() {
  fs.writeFileSync(POINTS_FILE, JSON.stringify(points, null, 2));
}

// Create Discord client
const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
    GatewayIntentBits.GuildMembers,
  ],
  partials: [Partials.Channel],
});

const PREFIX = "!";

client.once("ready", () => {
  console.log(`✅ Logged in as ${client.user.tag}`);
});

// ===== COMMAND HANDLER =====
client.on("messageCreate", async (message) => {
  if (message.author.bot || !message.content.startsWith(PREFIX)) return;

  const args = message.content.slice(PREFIX.length).trim().split(/ +/);
  const command = args.shift().toLowerCase();

  // 🧩 Admin Panel Command
  if (command === "panelpoints") {
    if (!message.member.permissions.has("Administrator")) {
      return message.reply("❌ Only admins can use this command.");
    }

    // Get all members (except bots)
    const members = await message.guild.members.fetch();
    const userOptions = members
      .filter((m) => !m.user.bot)
      .map((m) => ({
        label: m.user.username,
        value: m.user.id,
      }))
      .slice(0, 25); // Discord limit for select menus

    const selectMenu = new StringSelectMenuBuilder()
      .setCustomId("select_user")
      .setPlaceholder("Select a user to modify points")
      .addOptions(userOptions);

    const embed = new EmbedBuilder()
      .setTitle("🎮 Points Control Panel (Admin Only)")
      .setDescription("Select a user to manage their points.")
      .setColor("Blue");

    const row = new ActionRowBuilder().addComponents(selectMenu);

    await message.channel.send({ embeds: [embed], components: [row] });
  }

  // 🏅 Show someone's points
  if (command === "points") {
    const user = message.mentions.users.first() || message.author;
    const userPoints = points[user.id] || 0;
    return message.reply(`🏅 **${user.username}** has **${userPoints}** points.`);
  }

  // 🏆 Leaderboard
  if (command === "leaderboard") {
    if (Object.keys(points).length === 0)
      return message.reply("No points recorded yet.");

    const sorted = Object.entries(points).sort((a, b) => b[1] - a[1]);
    const leaderboard = sorted
      .slice(0, 10)
      .map(([id, pts], i) => `${i + 1}. <@${id}> — **${pts}** pts`)
      .join("\n");

    const embed = new EmbedBuilder()
      .setTitle("🏆 Points Leaderboard")
      .setDescription(leaderboard)
      .setColor("Gold");

    return message.channel.send({ embeds: [embed] });
  }
});

// ===== INTERACTIONS =====
client.on("interactionCreate", async (interaction) => {
  if (interaction.isStringSelectMenu() && interaction.customId === "select_user") {
    if (!interaction.member.permissions.has("Administrator")) {
      return interaction.reply({ content: "❌ You are not an admin.", ephemeral: true });
    }

    const selectedUserId = interaction.values[0];
    const selectedUser = await interaction.guild.members.fetch(selectedUserId);

    const addButton = new ButtonBuilder()
      .setCustomId(`add_${selectedUserId}`)
      .setLabel(`Add Points to ${selectedUser.user.username}`)
      .setStyle(ButtonStyle.Success);

    const removeButton = new ButtonBuilder()
      .setCustomId(`remove_${selectedUserId}`)
      .setLabel(`Remove Points from ${selectedUser.user.username}`)
      .setStyle(ButtonStyle.Danger);

    const row = new ActionRowBuilder().addComponents(addButton, removeButton);

    await interaction.reply({
      content: `✅ You selected **${selectedUser.user.username}**.`,
      components: [row],
      ephemeral: true,
    });
  }

  // When admin clicks Add or Remove button
  if (interaction.isButton()) {
    if (!interaction.member.permissions.has("Administrator")) {
      return interaction.reply({ content: "❌ You are not an admin.", ephemeral: true });
    }

    const [action, userId] = interaction.customId.split("_");

    // Open modal for point input
    const modal = new ModalBuilder()
      .setCustomId(`${action}_modal_${userId}`)
      .setTitle(action === "add" ? "Add Points" : "Remove Points");

    const input = new TextInputBuilder()
      .setCustomId("points_input")
      .setLabel("Enter the number of points")
      .setStyle(TextInputStyle.Short)
      .setPlaceholder("Example: 10")
      .setRequired(true);

    const firstRow = new ActionRowBuilder().addComponents(input);
    modal.addComponents(firstRow);

    await interaction.showModal(modal);
  }

  // Handle modal submit
  if (interaction.isModalSubmit()) {
    const [action, , userId] = interaction.customId.split("_");
    const amount = parseInt(interaction.fields.getTextInputValue("points_input"));
    const targetUser = await interaction.guild.members.fetch(userId);

    if (isNaN(amount) || amount <= 0) {
      return interaction.reply({
        content: "❌ Please enter a valid positive number.",
        ephemeral: true,
      });
    }

    if (!points[userId]) points[userId] = 0;

    if (action === "add") points[userId] += amount;
    if (action === "remove") points[userId] = Math.max(0, points[userId] - amount);

    savePoints();

    await interaction.reply({
      content: `✅ Updated **${targetUser.user.username}**: now has **${points[userId]}** points.`,
      ephemeral: true,
    });
  }
});

// ===== LOGIN =====
client.login("MTQyNTQ1MzAwOTU2Mjc2MzI4NA.GnQ3Mc.fhftDjF-HnSlvnrfgocjA4wIUXPjSdlDLZ1ZBM");





