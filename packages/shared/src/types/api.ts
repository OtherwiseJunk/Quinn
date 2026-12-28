import type { ServerConfig, ChannelConfig } from "./config.js";
import type { UserContext } from "./user.js";

export type UpdateServerConfigRequest = Partial<
  Omit<ServerConfig, "guildId">
>;

export interface GetServerConfigResponse {
  config: ServerConfig;
}

export type UpdateChannelConfigRequest = Partial<
  Omit<ChannelConfig, "channelId" | "guildId">
>;

export interface GetChannelConfigResponse {
  config: ChannelConfig;
}

export interface UpdateUserContextRequest {
  context: string;
}

export interface GetUserContextResponse {
  userContext: UserContext | null;
}

export interface UpdateAdminUserContextRequest {
  discordUserId: string;
  context: string;
}

export interface AddForbiddenUserRequest {
  discordUserId: string;
}

export interface GetSystemPromptResponse {
  prompt: string;
}

export interface UpdateSystemPromptRequest {
  prompt: string;
}

export interface DiscordChannel {
  id: string;
  name: string;
  /** 0=text, 4=category, 5=announcement, 10/11/12=thread, 15=forum, 16=media */
  type: number;
  /** A channel's category, or the channel a thread is in. */
  parent_id: string | null;
}

export interface GetContextMessageLimitResponse {
  limit: number;
}

export interface UpdateContextMessageLimitRequest {
  limit: number;
}

export interface ApiError {
  error: string;
  code?: string;
}
