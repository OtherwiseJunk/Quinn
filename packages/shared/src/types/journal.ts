/** One turn as Quinn experienced it: what was said, what Quinn thought, what Quinn did. */
export interface NewJournalEntry {
  userId: string;
  userName: string;
  /** Excerpt of the message Quinn reacted to. */
  message: string;
  /** Quinn's own words at the time; null if none were given. */
  thought: string | null;
  /** Facts recorded by the bot code, never written by the model. */
  actions: string[];
  /** True if this turn ended in a warning or timeout for the user. */
  isDiscipline: boolean;
}

export interface JournalEntry extends Omit<NewJournalEntry, "message"> {
  id: number;
  /** Null when the entry comes from another channel, so nothing said there leaks. */
  message: string | null;
  createdAt: string;
}

export interface Journal {
  /** Recent turns in this channel, oldest first. */
  entries: JournalEntry[];
  /** Older discipline of the current user, from any channel in the guild, oldest first. */
  discipline: JournalEntry[];
}
