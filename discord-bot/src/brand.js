const path = require("node:path");
const { AttachmentBuilder, EmbedBuilder } = require("discord.js");

const BRAND_NAME = "Wails";
const BRAND_COLOR = 0xe10600;
const LOGO_FILE_NAME = "wails-logo.png";
const LOGO_PATH = path.resolve(__dirname, "..", "assets", LOGO_FILE_NAME);

function createEmbed() {
  return new EmbedBuilder().setColor(BRAND_COLOR);
}

function brandEmbed(embed, footer = BRAND_NAME) {
  return embed.setThumbnail(`attachment://${LOGO_FILE_NAME}`).setFooter({ text: footer });
}

function logoAttachment() {
  return new AttachmentBuilder(LOGO_PATH, { name: LOGO_FILE_NAME });
}

module.exports = {
  BRAND_COLOR,
  BRAND_NAME,
  brandEmbed,
  createEmbed,
  logoAttachment,
};
