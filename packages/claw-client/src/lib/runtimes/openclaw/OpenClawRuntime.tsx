"use client";

import { Button } from "@/components/ui/Button";
import { openClawAdapter } from "@/lib/chat/openClawAdapter";
import type { CronJobRecord, CronRunEntry, CronStatusRecord } from "@/lib/cron";
import {
  OpenClawEngine,
  resolveChatSessionKey,
  type CompactSessionResult,
} from "@/lib/engines/openclaw/OpenClawEngine";
import type {
  AppStore,
  ArtifactStore,
  GatewayCommand,
  OpenClawEngineConfig,
  StoredMessage,
  UploadStore,
} from "@/lib/engines/types";
import { ConnectionState as OpenClawConnectionState } from "@/lib/gateway/types";
import type {
  Agent,
  AgentService,
  Attachment,
  AttachmentMeta,
  AttachmentService,
  ChatService,
  Command,
  CommandService,
  CompactConversationResult,
  ConnectionNoticeProps,
  ConnectionService,
  Conversation,
  ConversationId,
  ConversationMessage,
  ConversationService,
  ConversationSettingsService,
  GeneratedApp,
  GeneratedAppSummary,
  GeneratedOutputService,
  Model,
  ModelService,
  Runtime,
  RuntimeCapabilities,
  RuntimeConnection,
  RuntimeSettings,
  ScheduleService,
} from "@/lib/runtime/types";
import type { Settings } from "@/lib/storage";
import type { ModelChoice, SessionRow } from "@/types/gateway-responses";

export const OPENCLAW_RUNTIME_ID = "openclaw";

export interface OpenClawRuntimeEvents {
  onConnectionChange: (connection: RuntimeConnection) => void;
  onPairingRequired: (deviceId: string | null) => void;
  onAuthFailed: () => void;
  onSettingsChanged: (settings: Settings) => void;
  onSessionMetaChanged: (meta: Map<string, SessionRow>) => void;
  onModelsChanged: (models: ModelChoice[]) => void;
  onModelDefaultsChanged: (defaults: {
    workspaceDefault: string | null;
    byAgent: Map<string, string>;
    defaultAgentId: string | null;
  }) => void;
  onKnownAgentIdsChanged: (ids: Set<string>) => void;
  onSessionChanged: (conversationId: ConversationId) => void;
  onCronChanged: () => void;
}

function mapConnectionState(
  state: OpenClawConnectionState,
  pairingDeviceId: string | null,
): RuntimeConnection {
  if (state === OpenClawConnectionState.CONNECTED) {
    return { status: "connected" };
  }
  if (state === OpenClawConnectionState.CONNECTING) {
    return { status: "connecting" };
  }
  if (state === OpenClawConnectionState.AUTH_FAILED) {
    return {
      status: "authFailed",
      title: "Authentication failed",
      description: "Update your connection settings to reconnect.",
      severity: "error",
    };
  }
  if (state === OpenClawConnectionState.UNREACHABLE) {
    return {
      status: "unreachable",
      title: "Gateway unreachable",
      description: "The configured OpenClaw gateway could not be reached.",
      severity: "error",
    };
  }
  if (state === OpenClawConnectionState.PAIRING) {
    return {
      status: "connecting",
      title: "Device approval required",
      description: "This device needs to be approved on your server before it can connect.",
      severity: "warning",
      metadata: pairingDeviceId ? { deviceId: pairingDeviceId } : undefined,
    };
  }
  return { status: "disconnected" };
}

function mapConversation(row: {
  id: string;
  title: string;
  createdAt: number;
  clawKind: "main" | "extra";
  clawAgentId: string;
}): Conversation {
  return {
    runtimeId: OPENCLAW_RUNTIME_ID,
    id: row.id,
    agentId: row.clawAgentId,
    title: row.title,
    isDefault: row.clawKind === "main",
    createdAt: row.createdAt,
  };
}

function toRuntimeSettings(settings: RuntimeSettings): Settings {
  return {
    gatewayUrl: settings.endpoint,
    token: settings.token,
    deviceToken: settings.deviceToken,
  };
}

function mapCompactResult(result: CompactSessionResult): CompactConversationResult {
  return result;
}

function OpenClawConnectionNotice({ connection }: ConnectionNoticeProps) {
  const deviceId =
    connection.metadata && typeof connection.metadata["deviceId"] === "string"
      ? connection.metadata["deviceId"]
      : "";
  if (!deviceId) return null;
  const command = `openclaw devices approve ${deviceId}`;
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-overlay backdrop-blur-sm">
      <div className="bg-background rounded-xl shadow-float p-xl max-w-md w-full mx-ml text-center">
        <h2 className="text-lg font-bold text-text-neutral-primary mb-s">
          Device Pairing Required
        </h2>
        <p className="text-sm text-text-neutral-tertiary mb-ml">
          This device needs to be approved on your server before it can connect.
        </p>
        <code className="block px-m py-s bg-sunk-light rounded-s text-xs font-code text-text-neutral-secondary break-all select-all text-left">
          {command}
        </code>
        <div className="mt-ml">
          <Button
            variant="secondary"
            size="sm"
            onClick={() => {
              void navigator.clipboard.writeText(command);
            }}
          >
            Copy command
          </Button>
        </div>
        <p className="text-xs text-text-neutral-tertiary mt-ml">Retrying automatically&hellip;</p>
      </div>
    </div>
  );
}

export class OpenClawRuntime implements Runtime {
  readonly id = OPENCLAW_RUNTIME_ID;
  readonly name = "OpenClaw";
  readonly capabilities: RuntimeCapabilities = {
    agents: true,
    multipleConversations: true,
    modelSelection: true,
    thinkingControls: true,
    commands: true,
    generatedApps: true,
    artifacts: true,
    attachments: true,
    notifications: true,
    schedules: true,
    conversationReset: true,
    conversationCompaction: true,
  };

  private engine: OpenClawEngine;
  private events: OpenClawRuntimeEvents;
  private connectionState: OpenClawConnectionState = OpenClawConnectionState.DISCONNECTED;
  private pairingDeviceId: string | null = null;
  private knownAgentIds = new Set<string>();
  private changedListeners = new Set<(conversationId: ConversationId) => void>();

  constructor(config: OpenClawEngineConfig, events: OpenClawRuntimeEvents) {
    this.events = events;
    this.engine = new OpenClawEngine(config, {
      onConnectionStateChange: (state) => {
        this.connectionState = state;
        this.emitConnection();
      },
      onPairingRequired: (deviceId) => {
        this.pairingDeviceId = deviceId;
        this.events.onPairingRequired(deviceId);
        this.emitConnection();
      },
      onAuthFailed: this.events.onAuthFailed,
      onSettingsChanged: this.events.onSettingsChanged,
      onSessionMetaChanged: this.events.onSessionMetaChanged,
      onModelsChanged: this.events.onModelsChanged,
      onModelDefaultsChanged: this.events.onModelDefaultsChanged,
      onKnownAgentIdsChanged: (ids) => {
        this.knownAgentIds = ids;
        this.events.onKnownAgentIdsChanged(ids);
      },
      onSessionChanged: (sessionKey) => {
        const conversationId = this.toConversationId(sessionKey);
        this.events.onSessionChanged(conversationId);
        for (const listener of this.changedListeners) listener(conversationId);
      },
      onCronChanged: this.events.onCronChanged,
    });
  }

  private emitConnection(): void {
    this.events.onConnectionChange(this.connection.getState());
  }

  private toSessionKey(conversationId: ConversationId): string {
    return resolveChatSessionKey(conversationId, this.knownAgentIds);
  }

  private toConversationId(sessionKey: string): ConversationId {
    for (const agentId of this.knownAgentIds) {
      if (resolveChatSessionKey(agentId, this.knownAgentIds) === sessionKey) {
        return agentId;
      }
    }
    return sessionKey;
  }

  connection: ConnectionService = {
    getState: () => mapConnectionState(this.connectionState, this.pairingDeviceId),
    connect: () => this.engine.connect(),
    disconnect: () => this.engine.disconnect(),
    reconnect: (settings) => this.engine.reconnect(toRuntimeSettings(settings)),
    Notice: OpenClawConnectionNotice,
  };

  agents: AgentService = {
    list: async (): Promise<Agent[]> => {
      // Fetching conversations hydrates known agents and carries display names.
      const conversations = await this.engine.fetchThreadList();
      return conversations
        .filter((conversation) => conversation.clawKind === "main")
        .map((conversation) => ({
          runtimeId: this.id,
          id: conversation.clawAgentId,
          name: conversation.title,
        }));
    },
  };

  conversations: ConversationService = {
    list: async () => (await this.engine.fetchThreadList()).map(mapConversation),
    create: async ({ agentId, title }) => {
      const created = await this.engine.conversations.createSession(agentId, title);
      return {
        runtimeId: this.id,
        id: created.id,
        agentId,
        title: created.title ?? title ?? created.id,
        isDefault: false,
        createdAt: Date.parse(created.createdAt) || Date.now(),
        updatedAt: created.updatedAt ? Date.parse(created.updatedAt) : undefined,
      };
    },
    rename: async (id, title) => {
      await this.engine.conversations.renameSession(id, title);
      return {
        runtimeId: this.id,
        id,
        agentId: "",
        title,
        isDefault: false,
        createdAt: Date.now(),
      };
    },
    delete: async (id) => {
      await this.engine.conversations.deleteSession(id);
    },
    loadMessages: (id) =>
      this.engine.conversations.loadHistory(id) as Promise<ConversationMessage[]>,
    onChanged: (listener) => {
      this.changedListeners.add(listener);
      return () => {
        this.changedListeners.delete(listener);
      };
    },
  };

  chat: ChatService = {
    sendMessage: ({ conversationId, messages, abortController }) =>
      this.engine.sendMessage(conversationId, messages, abortController),
    abort: (conversationId) => this.engine.abort(conversationId),
    streamProtocol: openClawAdapter(),
  };

  conversationSettings: ConversationSettingsService = {
    getConversationMeta: async (id) => {
      const sessionKey = this.toSessionKey(id);
      const row = this.engine.sessionMeta.get(sessionKey);
      return {
        runtimeId: this.id,
        id,
        title: row?.label ?? row?.displayName ?? row?.derivedTitle ?? id,
        ...(row?.model ? { modelId: row.model } : {}),
        ...(row?.modelProvider ? { modelProvider: row.modelProvider } : {}),
        ...(row?.thinkingLevel ? { thinkingLevel: row.thinkingLevel } : {}),
        tokenUsage: {
          used: row?.totalTokens ?? row?.inputTokens ?? undefined,
          limit: row?.contextTokens ?? undefined,
          fresh: row?.totalTokensFresh ?? undefined,
        },
      };
    },
    setConversationTitle: async (id, title) => {
      await this.engine.patchSession(this.toSessionKey(id), { label: title });
      return this.conversationSettings!.getConversationMeta(id);
    },
    setConversationModel: async (id, modelId) => {
      await this.engine.patchSession(this.toSessionKey(id), { model: modelId });
      return this.conversationSettings!.getConversationMeta(id);
    },
    clearConversationModel: async (id) => {
      await this.engine.patchSession(this.toSessionKey(id), { model: null });
      return this.conversationSettings!.getConversationMeta(id);
    },
    setThinkingLevel: async (id, level) => {
      await this.engine.patchSession(this.toSessionKey(id), { thinkingLevel: level });
      return this.conversationSettings!.getConversationMeta(id);
    },
    clearThinkingLevel: async (id) => {
      await this.engine.patchSession(this.toSessionKey(id), { thinkingLevel: null });
      return this.conversationSettings!.getConversationMeta(id);
    },
    resetConversation: async (id) => {
      await this.engine.resetSession(this.toSessionKey(id));
      return this.conversationSettings!.getConversationMeta(id);
    },
    compactConversation: async (id) =>
      mapCompactResult(await this.engine.compactSession(this.toSessionKey(id))),
  };

  models: ModelService = {
    list: async (): Promise<Model[]> =>
      this.engine.availableModels.map((model) => ({
        id: model.id,
        name: model.name,
        provider: model.provider,
        contextWindow: model.contextWindow,
        capabilities: model.reasoning ? {} : undefined,
        thinking: model.reasoning
          ? {
              defaultLevel: "default",
              levels: [{ value: "default", label: "Default" }],
            }
          : undefined,
      })),
    getDefaultModelId: async () => this.engine.availableModels[0]?.id ?? "",
  };

  commands: CommandService = {
    list: async ({ agentId } = {}): Promise<Command[]> =>
      (await this.engine.fetchGatewayCommands(agentId ?? "main")).map((command) => ({
        name: command.name,
        description: command.description,
        argHint: command.argHint,
      })),
  };

  generatedOutputs: GeneratedOutputService = {
    listApps: async (): Promise<GeneratedAppSummary[]> =>
      (await this.engine.apps.listApps()).map((app) => ({
        runtimeId: this.id,
        id: app.id,
        title: app.title,
        source: {
          runtimeId: this.id,
          agentId: app.agentId,
          conversationId: this.toConversationId(app.sessionKey),
        },
        createdAt: app.createdAt,
        updatedAt: app.updatedAt,
      })),
    getApp: async (id): Promise<GeneratedApp> => {
      const app = await this.engine.apps.getApp(id);
      if (!app) throw new Error(`App not found: ${id}`);
      return {
        runtimeId: this.id,
        id: app.id,
        title: app.title,
        source: {
          runtimeId: this.id,
          agentId: app.agentId,
          conversationId: this.toConversationId(app.sessionKey),
        },
        createdAt: app.createdAt,
        updatedAt: app.updatedAt,
        content: app.content,
      };
    },
    deleteApp: (id) => this.engine.apps.deleteApp(id),
    listArtifacts: async ({ renderKind } = {}) =>
      (await this.engine.artifacts.listArtifacts(renderKind)).map((artifact) => ({
        runtimeId: this.id,
        id: artifact.id,
        title: artifact.title,
        renderKind: "file",
        providerKind: artifact.kind,
        source: {
          runtimeId: this.id,
          agentId: artifact.source.agentId,
          conversationId: this.toConversationId(artifact.source.sessionId),
        },
        createdAt: artifact.createdAt,
        updatedAt: artifact.updatedAt,
      })),
    getArtifact: async (id) => {
      const artifact = await this.engine.artifacts.getArtifact(id);
      if (!artifact) throw new Error(`Artifact not found: ${id}`);
      return {
        runtimeId: this.id,
        id: artifact.id,
        title: artifact.title,
        renderKind: "file",
        providerKind: artifact.kind,
        source: {
          runtimeId: this.id,
          agentId: artifact.source.agentId,
          conversationId: this.toConversationId(artifact.source.sessionId),
        },
        createdAt: artifact.createdAt,
        updatedAt: artifact.updatedAt,
        content: artifact.content,
        metadata: artifact.metadata,
      };
    },
    deleteArtifact: (id) => this.engine.artifacts.deleteArtifact(id),
    invokeTool: (tool, args, context) =>
      this.engine.apps.invokeTool(tool, args, this.toSessionKey(context.conversationId)),
  };

  attachments: AttachmentService = {
    put: async (params): Promise<AttachmentMeta> => {
      const upload = await this.engine.uploads.putUpload({
        sessionKey: this.toSessionKey(params.conversationId),
        name: params.name,
        mimeType: params.mimeType,
        content: params.content,
        size: params.size,
      });
      if (!upload) throw new Error("Attachment upload failed");
      return {
        runtimeId: this.id,
        id: upload.id,
        conversationId: this.toConversationId(upload.sessionKey),
        name: upload.name,
        mimeType: upload.mimeType,
        size: upload.size,
        renderKind: "file",
        createdAt: upload.createdAt,
      };
    },
    list: async ({ conversationId } = {}) =>
      (
        await this.engine.uploads.listUploads(
          conversationId ? this.toSessionKey(conversationId) : undefined,
        )
      ).map((upload) => ({
        runtimeId: this.id,
        id: upload.id,
        conversationId: this.toConversationId(upload.sessionKey),
        name: upload.name,
        mimeType: upload.mimeType,
        size: upload.size,
        renderKind: "file" as const,
        createdAt: upload.createdAt,
      })),
    get: async (id): Promise<Attachment> => {
      const upload = await this.engine.uploads.getUpload(id);
      if (!upload) throw new Error(`Attachment not found: ${id}`);
      return {
        runtimeId: this.id,
        id: upload.id,
        conversationId: this.toConversationId(upload.sessionKey),
        name: upload.name,
        mimeType: upload.mimeType,
        size: upload.size,
        renderKind: "file",
        createdAt: upload.createdAt,
        content: upload.content,
      };
    },
    delete: (id) => this.engine.uploads.deleteUpload(id),
  };

  schedules: ScheduleService = {
    list: () => this.engine.listCronJobs(),
    listRuns: () => this.engine.listCronRuns(),
    status: () => this.engine.getCronStatus(),
    update: async (id, patch): Promise<CronJobRecord> => {
      const ok = await this.engine.updateCronJob(id, patch);
      if (!ok) throw new Error(`Schedule update failed: ${id}`);
      return (
        (await this.engine.listCronJobs()).find((job) => job.id === id) ?? ({ id } as CronJobRecord)
      );
    },
    run: async (id, options): Promise<CronRunEntry | null> => {
      const ok = await this.engine.runCronJob(id, options?.mode);
      if (!ok) throw new Error(`Schedule run failed: ${id}`);
      return null;
    },
    delete: async (id) => {
      const ok = await this.engine.removeCronJob(id);
      if (!ok) throw new Error(`Schedule delete failed: ${id}`);
    },
  };

  notifications = {
    list: () => this.engine.listNotifications(),
    markRead: async (ids: string[]) => {
      await this.engine.markNotificationsRead(ids);
      return this.engine.listNotifications();
    },
    markAllRead: async () => {
      await this.engine.markNotificationsRead();
      return this.engine.listNotifications();
    },
  };

  // Compatibility accessors while UI surfaces are migrated to runtime services.
  get appStore(): AppStore {
    return this.engine.apps;
  }
  get artifactStore(): ArtifactStore {
    return this.engine.artifacts;
  }
  get uploadStore(): UploadStore {
    return this.engine.uploads;
  }
  get sessionMeta(): Map<string, SessionRow> {
    return this.engine.sessionMeta;
  }
  get availableModels(): ModelChoice[] {
    return this.engine.availableModels;
  }
  get pairingId(): string | null {
    return this.pairingDeviceId;
  }

  resolveConversationId(sessionKey: string): ConversationId {
    return this.toConversationId(sessionKey);
  }

  resolveProviderConversationId(conversationId: ConversationId): string {
    return this.toSessionKey(conversationId);
  }

  patchSession(sessionKey: string, patch: Record<string, unknown>): Promise<boolean> {
    return this.engine.patchSession(sessionKey, patch);
  }

  resetSession(sessionKey: string): Promise<boolean> {
    return this.engine.resetSession(sessionKey);
  }

  compactSession(sessionKey: string): Promise<CompactSessionResult> {
    return this.engine.compactSession(sessionKey);
  }

  fetchGatewayCommands(agentId?: string): Promise<GatewayCommand[]> {
    return this.engine.fetchGatewayCommands(agentId);
  }

  subscribeSessions(): Promise<void> {
    return this.engine.subscribeSessions();
  }

  listNotifications() {
    return this.engine.listNotifications();
  }

  markNotificationsRead(ids?: string[]) {
    return this.engine.markNotificationsRead(ids);
  }

  upsertNotification(
    notification: Parameters<OpenClawEngine["upsertNotification"]>[0],
  ): Promise<boolean> {
    return this.engine.upsertNotification(notification);
  }

  listCronJobs(): Promise<CronJobRecord[]> {
    return this.engine.listCronJobs();
  }

  listCronRuns(): Promise<CronRunEntry[]> {
    return this.engine.listCronRuns();
  }

  getCronStatus(): Promise<CronStatusRecord | null> {
    return this.engine.getCronStatus();
  }

  updateCronJob(id: string, patch: Record<string, unknown>): Promise<boolean> {
    return this.engine.updateCronJob(id, patch);
  }

  runCronJob(id: string, mode?: "force" | "due"): Promise<boolean> {
    return this.engine.runCronJob(id, mode);
  }

  removeCronJob(id: string): Promise<boolean> {
    return this.engine.removeCronJob(id);
  }
}

export { resolveChatSessionKey };
export type { CompactSessionResult, StoredMessage };
