"use client";

import type { AssistantTimelineSegment } from "@/lib/chat/timeline";
import type { CronJobRecord, CronRunEntry, CronStatusRecord } from "@/lib/cron";
import type { NotificationRecord } from "@/lib/notifications";
import type { StreamProtocolAdapter } from "@openuidev/react-headless";
import type { ComponentType } from "react";

export type RuntimeId = string;
export type AgentId = string;
export type ConversationId = string;
export type MessageId = string;
export type ModelId = string;
export type AppId = string;
export type ArtifactId = string;
export type AttachmentId = string;
export type ScheduleId = string;

export interface EntityRef {
  runtimeId: RuntimeId;
  id: string;
}

export function entityKey(ref: EntityRef): string {
  return `${ref.runtimeId}:${ref.id}`;
}

export type RuntimeIcon = { kind: "emoji"; value: string } | { kind: "avatarUrl"; value: string };

export interface Agent extends EntityRef {
  name: string;
  description?: string;
  icon?: RuntimeIcon;
}

export interface Conversation extends EntityRef {
  agentId: AgentId;
  title: string;
  isDefault: boolean;
  createdAt: number;
  updatedAt?: number;
}

export interface ToolCall {
  id: string;
  type: "function";
  function: {
    name: string;
    arguments: string;
  };
}

export type ConversationMessage =
  | {
      id: MessageId;
      role: "user";
      content: string;
    }
  | {
      id: MessageId;
      role: "assistant";
      content: string | null;
      timeline?: AssistantTimelineSegment[];
      toolCalls?: ToolCall[];
    }
  | {
      id: MessageId;
      role: "activity";
      activityType: string;
      content: Record<string, unknown>;
    };

export interface TokenUsage {
  used?: number;
  limit?: number;
  fresh?: boolean;
}

export interface ConversationMeta extends EntityRef {
  title: string;
  modelId?: ModelId;
  modelProvider?: string;
  thinkingLevel?: string;
  tokenUsage?: TokenUsage;
}

export interface ThinkingConfig {
  defaultLevel: string;
  levels: ThinkingLevel[];
}

export interface ThinkingLevel {
  value: string;
  label: string;
}

export interface Model {
  id: ModelId;
  name: string;
  provider: string;
  contextWindow?: number;
  capabilities?: {
    vision?: boolean;
  };
  thinking?: ThinkingConfig;
}

export interface Command {
  name: string;
  description: string;
  argHint?: string;
  args?: CommandArg[];
}

export interface CommandArg {
  name: string;
  description?: string;
  required?: boolean;
}

export interface SourceRef {
  runtimeId: RuntimeId;
  agentId?: AgentId;
  conversationId?: ConversationId;
}

export interface GeneratedAppSummary extends EntityRef {
  title: string;
  source: SourceRef;
  createdAt: string;
  updatedAt: string;
}

export interface GeneratedApp extends GeneratedAppSummary {
  content: string;
}

export type ArtifactRenderKind =
  | "markdown"
  | "image"
  | "pdf"
  | "code"
  | "text"
  | "html"
  | "ppt"
  | "file";

export interface ArtifactSummary extends EntityRef {
  title: string;
  renderKind: ArtifactRenderKind;
  providerKind?: string;
  source: SourceRef;
  createdAt: string;
  updatedAt: string;
}

export interface Artifact extends ArtifactSummary {
  content: unknown;
  mimeType?: string;
  fileName?: string;
  previewUrl?: string;
  metadata?: Record<string, unknown>;
}

export interface AttachmentMeta extends EntityRef {
  conversationId: ConversationId;
  name: string;
  mimeType: string;
  size: number;
  renderKind: ArtifactRenderKind;
  createdAt: string;
}

export interface Attachment extends AttachmentMeta {
  content: string;
}

export type ConnectionStatus =
  | "disconnected"
  | "connecting"
  | "connected"
  | "authFailed"
  | "unreachable";

export interface RuntimeConnection {
  status: ConnectionStatus;
  title?: string;
  description?: string;
  severity?: "info" | "warning" | "error";
  metadata?: Record<string, unknown>;
}

export interface ConnectionNoticeProps {
  connection: RuntimeConnection;
  onOpenSettings: () => void;
}

export interface RuntimeSettings {
  runtime?: RuntimeId;
  endpoint: string;
  token?: string;
  deviceToken?: string;
}

export interface RuntimeCapabilities {
  agents: boolean;
  multipleConversations: boolean;
  modelSelection: boolean;
  thinkingControls: boolean;
  commands: boolean;
  generatedApps: boolean;
  artifacts: boolean;
  attachments: boolean;
  notifications: boolean;
  schedules: boolean;
  conversationReset: boolean;
  conversationCompaction: boolean;
}

export interface CompactConversationResult {
  ok: boolean;
  compacted: boolean;
  tokensBefore: number | null;
  tokensAfter: number | null;
  reason: string | null;
}

export interface ConnectionService {
  getState(): RuntimeConnection;
  connect(): Promise<void>;
  disconnect(): Promise<void>;
  reconnect(settings: RuntimeSettings): Promise<void> | void;
  Notice?: ComponentType<ConnectionNoticeProps>;
}

export interface AgentService {
  list(): Promise<Agent[]>;
}

export interface ConversationService {
  list(): Promise<Conversation[]>;
  create(params: { agentId: AgentId; title?: string }): Promise<Conversation>;
  rename(id: ConversationId, title: string): Promise<Conversation>;
  delete(id: ConversationId): Promise<void>;
  loadMessages(id: ConversationId): Promise<ConversationMessage[]>;
  onChanged(listener: (id: ConversationId) => void): () => void;
}

export interface ChatService {
  sendMessage(params: {
    conversationId: ConversationId;
    messages: unknown[];
    abortController: AbortController;
  }): Promise<Response>;
  abort(conversationId: ConversationId): Promise<void>;
  streamProtocol: StreamProtocolAdapter;
}

export interface ConversationSettingsService {
  getConversationMeta(id: ConversationId): Promise<ConversationMeta>;
  setConversationTitle(id: ConversationId, title: string): Promise<ConversationMeta>;
  setConversationModel(id: ConversationId, modelId: ModelId): Promise<ConversationMeta>;
  clearConversationModel(id: ConversationId): Promise<ConversationMeta>;
  setThinkingLevel(id: ConversationId, level: string): Promise<ConversationMeta>;
  clearThinkingLevel(id: ConversationId): Promise<ConversationMeta>;
  resetConversation(id: ConversationId): Promise<ConversationMeta>;
  compactConversation(id: ConversationId): Promise<CompactConversationResult>;
}

export interface ModelService {
  list(): Promise<Model[]>;
  getDefaultModelId(params?: {
    agentId?: AgentId;
    conversationId?: ConversationId;
  }): Promise<ModelId>;
}

export interface CommandService {
  list(params?: { agentId?: AgentId; conversationId?: ConversationId }): Promise<Command[]>;
  run?(
    conversationId: ConversationId,
    commandName: string,
    args: string,
  ): Promise<{ handled: boolean; message?: string }>;
}

export interface GeneratedOutputService {
  listApps(): Promise<GeneratedAppSummary[]>;
  getApp(id: AppId): Promise<GeneratedApp>;
  deleteApp(id: AppId): Promise<void>;
  listArtifacts(params?: { renderKind?: ArtifactRenderKind }): Promise<ArtifactSummary[]>;
  getArtifact(id: ArtifactId): Promise<Artifact>;
  deleteArtifact(id: ArtifactId): Promise<void>;
  invokeTool?(
    tool: string,
    args: Record<string, unknown>,
    context: { conversationId: ConversationId },
  ): Promise<unknown>;
}

export interface AttachmentService {
  put(params: {
    conversationId: ConversationId;
    name: string;
    mimeType: string;
    content: string;
    size?: number;
  }): Promise<AttachmentMeta>;
  list(params?: { conversationId?: ConversationId }): Promise<AttachmentMeta[]>;
  get(id: AttachmentId): Promise<Attachment>;
  delete(id: AttachmentId): Promise<void>;
}

export interface NotificationService {
  list(): Promise<NotificationRecord[]>;
  markRead(ids: string[]): Promise<NotificationRecord[]>;
  markAllRead(): Promise<NotificationRecord[]>;
}

export interface ScheduleService {
  list(): Promise<CronJobRecord[]>;
  listRuns(params?: { scheduleId?: ScheduleId; limit?: number }): Promise<CronRunEntry[]>;
  status(): Promise<CronStatusRecord | null>;
  update(id: ScheduleId, patch: Record<string, unknown>): Promise<CronJobRecord>;
  run(id: ScheduleId, options?: { mode?: "force" | "due" }): Promise<CronRunEntry | null>;
  delete(id: ScheduleId): Promise<void>;
}

export interface Runtime {
  readonly id: RuntimeId;
  readonly name: string;
  readonly capabilities: RuntimeCapabilities;
  connection: ConnectionService;
  agents: AgentService;
  conversations: ConversationService;
  chat: ChatService;
  conversationSettings?: ConversationSettingsService;
  models?: ModelService;
  commands?: CommandService;
  generatedOutputs?: GeneratedOutputService;
  attachments?: AttachmentService;
  notifications?: NotificationService;
  schedules?: ScheduleService;
}
