import { IntentsBitField } from "discord.js";
import { Client } from "discordx";

export const bot = new Client({
  intents: [
    IntentsBitField.Flags.Guilds,
    IntentsBitField.Flags.GuildMessages,
    IntentsBitField.Flags.MessageContent,
    IntentsBitField.Flags.GuildMessageReactions,
    // Keeps the custom emoji list current when emojis are added or removed
    IntentsBitField.Flags.GuildExpressions,
  ],
  silent: false,
});
