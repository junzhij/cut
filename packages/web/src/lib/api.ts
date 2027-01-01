import type {
  AgentProviderId,
  AgentStatusInfo,
  AgentStreamEvent,
  AgentTurn,
  AnnotationUploadResponse,
  AppMcpSnippetResponse,
  AppTurnActionSummary,
  AuthStatusResponse,
  BrandKitAsset,
  BrandKitDocument,
  BrandKitPreset,
  ChatSession,
  ContextMention,
  CreateGlobalBrandKitRequest,
  CreateProjectRequest,
  FsBrowseResponse,
  GlobalBrandKitRecord,
  ImportProjectRequest,
  ImportTranscriptRequest,
  LibraryAssetKind,
  LibraryAuditReport,
  LibraryBatchOrganizePatch,
  LibraryBatchOrganizeResult,
  LibraryFolderRecord,
  LibraryFoldersResponse,
  LibraryImportMode,
  LibraryBatchImportResult,
  LibraryImportResult,
  LibraryImportTarget,
  LibraryItemRecord,
  LibraryRescanResult,
  LibraryRootRecord,
  LibrarySearchQuery,
  LibrarySearchResponse,
  LoginResponse,
  MarketTemplate,
  McpBridgeStatus,
  MountProjectBrandKitRequest,
  PatchTranscriptRequest,
  PendingEditKind,
  PendingVideoEdit,
  PermissionDecision,
  PermissionRequestPayload,
  ProjectBrandKitResponse,
  ProjectMediaAsset,
  ProjectRecord,
  ProjectReferenceRecord,
  ProjectReferencesResponse,
  ProjectResourcesResponse,
  ProjectTranscriptResponse,
  PushProjectBrandKitRequest,
  QueuedTurnItem,
  ReferenceAnalysisResponse,
  ReferenceQuotaStatus,
  ReferenceUploadResponse,
  ResourceMediaMeta,
  SendMessageRequest,
  SettingsResponse,
  SkillDetail,
  SkillInfo,
  TemplateInspection,
  TemplateIssue,
  TemplateSourceRecord,
  TemplateUpdateCheck,
  SkillLintReport,
  TranscribeMediaRequest,
  UpdateBrandKitRequest,
  UpdateGlobalBrandKitRequest,
  UpdateProjectRequest,
  UpdateSettingsRequest,
  UpsertSkillRequest,
  WsTicketResponse,
  UploadSkip,
} from "@cut/shared";
import { batchUploads, sendUploadBatches } from "@cut/shared";

export class ApiError extends Error {
  status: number;
  /** Stable reason some endpoints send beside the message. */
  code: string | null;
  constructor(status: number, message: string, code: string | null = null) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
  }
}

let onUnauthorized: (() => void) | null = null;

/** Called when a request that needs a login is refused, i.e. the session expired or was revoked. */
export function setUnauthorizedHandler(handler: (() => void) | null): void {
  onUnauthorized = handler;
}

function reportUnauthorized(url: string, status: number): void {
  // Login answers 401 for a wrong token, which the login form reports itself
  if (status === 401 && url !== "/api/auth/login") onUnauthorized?.();
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers);
  if (init?.body && !(init.body instanceof FormData) && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }

  const res = await fetch(url, {
    ...init,
    headers,
    credentials: "same-origin",
  });

  const text = await res.text();
  let data: unknown = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = { error: text };
    }
  }

  if (!res.ok) {
    reportUnauthorized(url, res.status);
    const errMsg =
      data && typeof data === "object" && "error" in data && typeof data.error === "string"
        ? data.error
        : `Request failed (${res.status})`;
    const code =
      data && typeof data === "object" && "code" in data && typeof data.code === "string"
        ? data.code
        : null;
    throw new ApiError(res.status, errMsg, code);
  }

  return data as T;
}

interface ReferencesUploadResponse {
  references: ProjectReferenceRecord[];
  added: ProjectReferenceRecord[];
  skipped: UploadSkip[];
  quota: ReferenceQuotaStatus;
  projectWritable: boolean;
  storageMode: "project" | "cut_home_fallback";
}

export interface SessionHistoryResponse {
  session: ChatSession;
  turns: AgentTurn[];
  events: AgentStreamEvent[];
  queue: QueuedTurnItem[];
  pendingPermissions: PermissionRequestPayload[];
}

export interface StudioFileItem {
  name: string;
  path: string;
  type: "file" | "directory";
  children?: StudioFileItem[];
}

export interface CreatePendingEditInput {
  sessionId?: string | null;
  kind: PendingEditKind;
  compositionPath?: string;
  time: number;
  endTime?: number;
  note?: string;
  element?: PendingVideoEdit["element"];
  pin?: PendingVideoEdit["pin"];
  strokes?: PendingVideoEdit["strokes"];
  scriptEdit?: PendingVideoEdit["scriptEdit"];
  annotationImagePath?: string;
  annotationImageUrl?: string;
}

export const api = {
  // ── Auth ────────────────────────────────────────────────────────────────
  getAuthStatus(): Promise<AuthStatusResponse> {
    return requestJson<AuthStatusResponse>("/api/auth/status");
  },

  login(token: string): Promise<LoginResponse> {
    return requestJson<LoginResponse>("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ token }),
    });
  },

  logout(): Promise<{ ok: boolean }> {
    return requestJson<{ ok: boolean }>("/api/auth/logout", { method: "POST" });
  },

  getWsTicket(): Promise<WsTicketResponse> {
    return requestJson<WsTicketResponse>("/api/auth/ws-ticket", { method: "POST" });
  },

  // ── Projects & Host FS ──────────────────────────────────────────────────
  listProjects(): Promise<{ projects: ProjectRecord[] }> {
    return requestJson<{ projects: ProjectRecord[] }>("/api/cut/projects");
  },

  createProject(
    body: CreateProjectRequest,
  ): Promise<{ project: ProjectRecord; initialPrompt?: string }> {
    return requestJson<{ project: ProjectRecord; initialPrompt?: string }>("/api/cut/projects", {
      method: "POST",
      body: JSON.stringify(body),
    });
  },

  importProject(body: ImportProjectRequest): Promise<{ project: ProjectRecord }> {
    return requestJson<{ project: ProjectRecord }>("/api/cut/projects/import", {
      method: "POST",
      body: JSON.stringify(body),
    });
  },

  updateProject(id: string, body: UpdateProjectRequest): Promise<{ project: ProjectRecord }> {
    return requestJson<{ project: ProjectRecord }>(`/api/cut/projects/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify(body),
    });
  },

  deleteProject(id: string, deleteFiles = false): Promise<{ ok: boolean }> {
    const qs = deleteFiles ? "?deleteFiles=true" : "";
    return requestJson<{ ok: boolean }>(
      `/api/cut/projects/${encodeURIComponent(id)}${qs}`,
      { method: "DELETE" },
    );
  },

  async uploadReferenceVideo(projectId: string, file: File): Promise<ReferenceUploadResponse> {
    const form = new FormData();
    form.append("file", file);
    return requestJson<ReferenceUploadResponse>(
      `/api/cut/projects/${encodeURIComponent(projectId)}/reference`,
      { method: "POST", body: form },
    );
  },

  uploadAnnotation(projectId: string, dataUrl: string): Promise<AnnotationUploadResponse> {
    return requestJson<AnnotationUploadResponse>(
      `/api/cut/projects/${encodeURIComponent(projectId)}/annotations`,
      {
        method: "POST",
        body: JSON.stringify({ dataUrl }),
      },
    );
  },

  browseFs(path?: string): Promise<FsBrowseResponse> {
    const qs = path ? `?path=${encodeURIComponent(path)}` : "";
    return requestJson<FsBrowseResponse>(`/api/fs/browse${qs}`);
  },

  listSkills(): Promise<{ skills: SkillInfo[] }> {
    return requestJson<{ skills: SkillInfo[] }>("/api/skills");
  },

  getSkillDetail(name: string): Promise<{ skill: SkillDetail }> {
    return requestJson<{ skill: SkillDetail }>(`/api/skills/${encodeURIComponent(name)}`);
  },

  lintSkill(
    content: string,
  ): Promise<{ report: SkillLintReport; frontmatter: Record<string, unknown> }> {
    return requestJson<{ report: SkillLintReport; frontmatter: Record<string, unknown> }>(
      "/api/skills/lint",
      {
        method: "POST",
        body: JSON.stringify({ content }),
      },
    );
  },

  upsertSkill(name: string, body: UpsertSkillRequest): Promise<{ skill: SkillDetail }> {
    return requestJson<{ skill: SkillDetail }>(`/api/skills/${encodeURIComponent(name)}`, {
      method: "PUT",
      body: JSON.stringify(body),
    });
  },

  deleteSkill(name: string, force = false): Promise<{ ok: boolean }> {
    const qs = force ? "?force=true" : "";
    return requestJson<{ ok: boolean }>(`/api/skills/${encodeURIComponent(name)}${qs}`, {
      method: "DELETE",
    });
  },

  // ── Studio Project Metadata / Selection / Files ─────────────────────────
  async listProjectFiles(projectId: string): Promise<StudioFileItem[]> {
    try {
      const res = await requestJson<{
        id?: string;
        dir?: string;
        title?: string;
        files?: string[];
        compositions?: string[];
      }>(`/api/projects/${encodeURIComponent(projectId)}`);
      const list = Array.isArray(res.files) ? res.files : [];
      return list.map((p) => ({
        name: p.split("/").pop() ?? p,
        path: p,
        type: "file" as const,
      }));
    } catch {
      return [];
    }
  },

  async getStudioSelection(projectId: string): Promise<Record<string, unknown> | null> {
    try {
      const res = await requestJson<{ selection?: Record<string, unknown> | null }>(
        `/api/projects/${encodeURIComponent(projectId)}/selection`,
      );
      return res.selection ?? null;
    } catch {
      return null;
    }
  },

  // ── Agents & Sessions ───────────────────────────────────────────────────
  getAgentsStatus(refresh = false): Promise<{ agents: AgentStatusInfo[] }> {
    const qs = refresh ? "?refresh=1" : "";
    return requestJson<{ agents: AgentStatusInfo[] }>(`/api/agents/status${qs}`);
  },

  listAppSessions(ensureDefault = true): Promise<{ sessions: ChatSession[] }> {
    const qs = ensureDefault ? "" : "?ensureDefault=0";
    return requestJson<{ sessions: ChatSession[] }>(`/api/cut/app/sessions${qs}`);
  },

  createAppSession(body?: {
    title?: string;
    agentId?: AgentProviderId;
    model?: string;
    permissionMode?: ChatSession["permissionMode"];
    thinkingEffort?: ChatSession["thinkingEffort"];
    activeSkills?: string[];
  }): Promise<{ session: ChatSession }> {
    return requestJson<{ session: ChatSession }>("/api/cut/app/sessions", {
      method: "POST",
      body: JSON.stringify(body ?? {}),
    });
  },

  listProjectSessions(projectId: string): Promise<{ sessions: ChatSession[] }> {
    return requestJson<{ sessions: ChatSession[] }>(
      `/api/projects/${encodeURIComponent(projectId)}/sessions`,
    );
  },

  createSession(
    projectId: string,
    body?: {
      title?: string;
      agentId?: AgentProviderId;
      model?: string;
      permissionMode?: ChatSession["permissionMode"];
      thinkingEffort?: ChatSession["thinkingEffort"];
      activeSkills?: string[];
    },
  ): Promise<{ session: ChatSession }> {
    return requestJson<{ session: ChatSession }>(
      `/api/projects/${encodeURIComponent(projectId)}/sessions`,
      {
        method: "POST",
        body: JSON.stringify(body ?? {}),
      },
    );
  },

  updateSession(
    sessionId: string,
    body: Partial<{
      title: string;
      agentId: AgentProviderId;
      model: string;
      permissionMode: ChatSession["permissionMode"];
      thinkingEffort: ChatSession["thinkingEffort"];
      activeSkills: string[];
    }>,
  ): Promise<{ session: ChatSession }> {
    return requestJson<{ session: ChatSession }>(
      `/api/sessions/${encodeURIComponent(sessionId)}`,
      {
        method: "PATCH",
        body: JSON.stringify(body),
      },
    );
  },

  getSessionHistory(sessionId: string, afterSeq = 0): Promise<SessionHistoryResponse> {
    return requestJson<SessionHistoryResponse>(
      `/api/sessions/${encodeURIComponent(sessionId)}/history?afterSeq=${afterSeq}`,
    );
  },

  sendMessage(
    sessionId: string,
    body: SendMessageRequest & { mentions?: ContextMention[] },
  ): Promise<{
    turn?: AgentTurn;
    queued?: boolean;
    queue?: QueuedTurnItem[];
    session?: ChatSession;
  }> {
    return requestJson(`/api/sessions/${encodeURIComponent(sessionId)}/messages`, {
      method: "POST",
      body: JSON.stringify(body),
    });
  },

  steerSession(
    sessionId: string,
    body: SendMessageRequest,
  ): Promise<{ turn?: AgentTurn; session?: ChatSession }> {
    return requestJson(`/api/sessions/${encodeURIComponent(sessionId)}/steer`, {
      method: "POST",
      body: JSON.stringify({ ...body, mode: "steer" }),
    });
  },

  cancelSession(sessionId: string): Promise<{ ok: boolean }> {
    return requestJson<{ ok: boolean }>(
      `/api/sessions/${encodeURIComponent(sessionId)}/cancel`,
      { method: "POST" },
    );
  },

  undoTurn(
    sessionId: string,
    turnId: string,
  ): Promise<{
    ok: boolean;
    rolledBackTurnIds?: string[];
    restoredCount?: number;
    preservedNonReversibleCount?: number;
    summary?: AppTurnActionSummary;
    /** Changes outside the project files that could not be put back. */
    failed?: string[];
    turns?: AgentTurn[];
  }> {
    return requestJson(
      `/api/sessions/${encodeURIComponent(sessionId)}/turns/${encodeURIComponent(turnId)}/undo`,
      { method: "POST" },
    );
  },

  resolvePermission(
    sessionId: string,
    requestId: string,
    decision: PermissionDecision,
  ): Promise<{ ok: boolean }> {
    return requestJson<{ ok: boolean }>(
      `/api/sessions/${encodeURIComponent(sessionId)}/permission`,
      {
        method: "POST",
        body: JSON.stringify({ requestId, decision }),
      },
    );
  },

  // ── Pending Video Edits ─────────────────────────────────────────────────
  listPendingEdits(projectId: string): Promise<{ edits: PendingVideoEdit[] }> {
    return requestJson<{ edits: PendingVideoEdit[] }>(
      `/api/projects/${encodeURIComponent(projectId)}/pending-edits`,
    );
  },

  createPendingEdit(
    projectId: string,
    body: CreatePendingEditInput,
  ): Promise<{ edit: PendingVideoEdit }> {
    return requestJson<{ edit: PendingVideoEdit }>(
      `/api/projects/${encodeURIComponent(projectId)}/pending-edits`,
      {
        method: "POST",
        body: JSON.stringify(body),
      },
    );
  },

  updatePendingEdit(
    editId: string,
    body: { note?: string; time?: number; endTime?: number },
  ): Promise<{ edit: PendingVideoEdit }> {
    return requestJson<{ edit: PendingVideoEdit }>(
      `/api/pending-edits/${encodeURIComponent(editId)}`,
      {
        method: "PATCH",
        body: JSON.stringify(body),
      },
    );
  },

  deletePendingEdit(editId: string): Promise<{ ok: boolean }> {
    return requestJson<{ ok: boolean }>(
      `/api/pending-edits/${encodeURIComponent(editId)}`,
      { method: "DELETE" },
    );
  },

  clearPendingEdits(projectId: string): Promise<{ ok: boolean; removed: number }> {
    return requestJson<{ ok: boolean; removed: number }>(
      `/api/projects/${encodeURIComponent(projectId)}/pending-edits`,
      { method: "DELETE" },
    );
  },

  // ── MCP Status ──────────────────────────────────────────────────────────
  async getMcpStatus(projectId: string): Promise<McpBridgeStatus | null> {
    try {
      return await requestJson<McpBridgeStatus>(
        `/api/projects/${encodeURIComponent(projectId)}/mcp-status`,
      );
    } catch {
      return null;
    }
  },

  // ── Settings ────────────────────────────────────────────────────────────
  getSettings(): Promise<SettingsResponse> {
    return requestJson<SettingsResponse>("/api/settings");
  },

  updateSettings(body: UpdateSettingsRequest): Promise<SettingsResponse> {
    return requestJson<SettingsResponse>("/api/settings", {
      method: "PUT",
      body: JSON.stringify(body),
    });
  },

  refreshMediaProbe(): Promise<SettingsResponse> {
    return requestJson<SettingsResponse>("/api/settings/media-probe", {
      method: "POST",
    });
  },

  // ── Media Assets, Transcript, Brand Kit & Reference ─────────────────────
  listMediaAssets(projectId: string): Promise<{ assets: ProjectMediaAsset[] }> {
    return requestJson<{ assets: ProjectMediaAsset[] }>(
      `/api/cut/projects/${encodeURIComponent(projectId)}/media-assets`,
    );
  },

  async uploadMediaAsset(projectId: string, file: File): Promise<{ asset: ProjectMediaAsset }> {
    const form = new FormData();
    form.append("file", file);
    return requestJson<{ asset: ProjectMediaAsset }>(
      `/api/cut/projects/${encodeURIComponent(projectId)}/media-upload`,
      { method: "POST", body: form },
    );
  },

  getTranscript(projectId: string): Promise<ProjectTranscriptResponse> {
    return requestJson<ProjectTranscriptResponse>(
      `/api/cut/projects/${encodeURIComponent(projectId)}/transcript`,
    );
  },

  transcribeMedia(
    projectId: string,
    body: TranscribeMediaRequest,
  ): Promise<ProjectTranscriptResponse> {
    return requestJson<ProjectTranscriptResponse>(
      `/api/cut/projects/${encodeURIComponent(projectId)}/transcript/transcribe`,
      {
        method: "POST",
        body: JSON.stringify(body),
      },
    );
  },

  importTranscript(
    projectId: string,
    body: ImportTranscriptRequest,
  ): Promise<ProjectTranscriptResponse> {
    return requestJson<ProjectTranscriptResponse>(
      `/api/cut/projects/${encodeURIComponent(projectId)}/transcript/import`,
      {
        method: "POST",
        body: JSON.stringify(body),
      },
    );
  },

  patchTranscript(
    projectId: string,
    body: PatchTranscriptRequest,
  ): Promise<ProjectTranscriptResponse> {
    return requestJson<ProjectTranscriptResponse>(
      `/api/cut/projects/${encodeURIComponent(projectId)}/transcript`,
      {
        method: "PATCH",
        body: JSON.stringify(body),
      },
    );
  },

  getTranscriptExportUrl(
    projectId: string,
    format: "srt" | "vtt",
    excludeCut = true,
  ): string {
    return `/api/cut/projects/${encodeURIComponent(projectId)}/transcript/export?format=${format}&excludeCut=${excludeCut}`;
  },

  // ── Template Market ─────────────────────────────────────────────────────
  listTemplateSources(): Promise<{ sources: TemplateSourceRecord[] }> {
    return requestJson("/api/cut/market/sources");
  },

  listMarketTemplates(): Promise<{ templates: MarketTemplate[] }> {
    return requestJson("/api/cut/market/templates");
  },

  /** Downloads and checks one template; the answer says what is wrong with it, if anything. */
  prepareMarketTemplate(sourceId: string, name: string): Promise<{ issue: TemplateIssue | null; recipe: string | null }> {
    return requestJson(
      `/api/cut/market/templates/${encodeURIComponent(sourceId)}/${encodeURIComponent(name)}/prepare`,
      { method: "POST" },
    );
  },

  inspectTemplateRepo(body: {
    repo: string;
    ref?: string;
  }): Promise<{ inspection: TemplateInspection }> {
    return requestJson("/api/cut/market/sources/inspect", {
      method: "POST",
      body: JSON.stringify(body),
    });
  },

  addTemplateSource(body: {
    repo: string;
    ref?: string | null;
    commit: string;
  }): Promise<{ source: TemplateSourceRecord }> {
    return requestJson("/api/cut/market/sources", { method: "POST", body: JSON.stringify(body) });
  },

  checkTemplateSource(sourceId: string): Promise<{ check: TemplateUpdateCheck }> {
    return requestJson(`/api/cut/market/sources/${encodeURIComponent(sourceId)}/check`, {
      method: "POST",
    });
  },

  updateTemplateSource(
    sourceId: string,
    commit?: string,
  ): Promise<{ source: TemplateSourceRecord }> {
    return requestJson(`/api/cut/market/sources/${encodeURIComponent(sourceId)}/update`, {
      method: "POST",
      body: JSON.stringify({ commit }),
    });
  },

  setTemplateSourceEnabled(
    sourceId: string,
    enabled: boolean,
  ): Promise<{ source: TemplateSourceRecord }> {
    return requestJson(`/api/cut/market/sources/${encodeURIComponent(sourceId)}`, {
      method: "PATCH",
      body: JSON.stringify({ enabled }),
    });
  },

  removeTemplateSource(sourceId: string): Promise<{ ok: true }> {
    return requestJson(`/api/cut/market/sources/${encodeURIComponent(sourceId)}`, {
      method: "DELETE",
    });
  },

  // ── Global Brand Kit Library (~/.cut/brand-kits/) ───────────────────────
  listGlobalBrandKits(): Promise<{
    brandKits: GlobalBrandKitRecord[];
    presets: readonly BrandKitPreset[];
  }> {
    return requestJson<{
      brandKits: GlobalBrandKitRecord[];
      presets: readonly BrandKitPreset[];
    }>("/api/brand-kits");
  },

  getGlobalBrandKit(kitId: string): Promise<{ brandKit: GlobalBrandKitRecord }> {
    return requestJson<{ brandKit: GlobalBrandKitRecord }>(
      `/api/brand-kits/${encodeURIComponent(kitId)}`,
    );
  },

  createGlobalBrandKit(
    body: CreateGlobalBrandKitRequest,
  ): Promise<{ brandKit: GlobalBrandKitRecord }> {
    return requestJson<{ brandKit: GlobalBrandKitRecord }>("/api/brand-kits", {
      method: "POST",
      body: JSON.stringify(body),
    });
  },

  updateGlobalBrandKit(
    kitId: string,
    body: UpdateGlobalBrandKitRequest,
  ): Promise<{ brandKit: GlobalBrandKitRecord }> {
    return requestJson<{ brandKit: GlobalBrandKitRecord }>(
      `/api/brand-kits/${encodeURIComponent(kitId)}`,
      {
        method: "PUT",
        body: JSON.stringify(body),
      },
    );
  },

  deleteGlobalBrandKit(kitId: string): Promise<{ ok: boolean }> {
    return requestJson<{ ok: boolean }>(`/api/brand-kits/${encodeURIComponent(kitId)}`, {
      method: "DELETE",
    });
  },

  async uploadGlobalBrandAsset(
    kitId: string,
    file: File,
    role: "logo" | "font" | "media",
  ): Promise<{ asset: BrandKitAsset; brandKit: GlobalBrandKitRecord }> {
    const form = new FormData();
    form.append("file", file);
    form.append("role", role);
    return requestJson<{ asset: BrandKitAsset; brandKit: GlobalBrandKitRecord }>(
      `/api/brand-kits/${encodeURIComponent(kitId)}/assets`,
      { method: "POST", body: form },
    );
  },

  deleteGlobalBrandAsset(
    kitId: string,
    filename: string,
  ): Promise<{ ok: boolean; brandKit: GlobalBrandKitRecord }> {
    return requestJson<{ ok: boolean; brandKit: GlobalBrandKitRecord }>(
      `/api/brand-kits/${encodeURIComponent(kitId)}/assets/${encodeURIComponent(filename)}`,
      { method: "DELETE" },
    );
  },

  // ── Project Brand Kit Binding, Materialization & Sync ───────────────────
  getBrandKit(projectId: string): Promise<ProjectBrandKitResponse> {
    return requestJson<ProjectBrandKitResponse>(
      `/api/cut/projects/${encodeURIComponent(projectId)}/brand-kit`,
    );
  },

  mountBrandKit(
    projectId: string,
    body: MountProjectBrandKitRequest,
  ): Promise<ProjectBrandKitResponse> {
    return requestJson<ProjectBrandKitResponse>(
      `/api/cut/projects/${encodeURIComponent(projectId)}/brand-kit/mount`,
      {
        method: "POST",
        body: JSON.stringify(body),
      },
    );
  },

  pullBrandKit(projectId: string): Promise<ProjectBrandKitResponse> {
    return requestJson<ProjectBrandKitResponse>(
      `/api/cut/projects/${encodeURIComponent(projectId)}/brand-kit/pull`,
      { method: "POST" },
    );
  },

  pushBrandKit(
    projectId: string,
    body: PushProjectBrandKitRequest,
  ): Promise<ProjectBrandKitResponse & { savedGlobalKit: GlobalBrandKitRecord }> {
    return requestJson<ProjectBrandKitResponse & { savedGlobalKit: GlobalBrandKitRecord }>(
      `/api/cut/projects/${encodeURIComponent(projectId)}/brand-kit/push`,
      {
        method: "POST",
        body: JSON.stringify(body),
      },
    );
  },

  saveBrandKit(
    projectId: string,
    body: UpdateBrandKitRequest,
  ): Promise<ProjectBrandKitResponse> {
    return requestJson<ProjectBrandKitResponse>(
      `/api/cut/projects/${encodeURIComponent(projectId)}/brand-kit`,
      {
        method: "PUT",
        body: JSON.stringify(body),
      },
    );
  },

  detachBrandKit(
    projectId: string,
  ): Promise<ProjectBrandKitResponse & { ok: boolean }> {
    return requestJson<ProjectBrandKitResponse & { ok: boolean }>(
      `/api/cut/projects/${encodeURIComponent(projectId)}/brand-kit`,
      { method: "DELETE" },
    );
  },

  restoreBrandKit(
    projectId: string,
    snapshotOid: string,
  ): Promise<ProjectBrandKitResponse> {
    return requestJson<ProjectBrandKitResponse>(
      `/api/cut/projects/${encodeURIComponent(projectId)}/brand-kit/restore`,
      {
        method: "POST",
        body: JSON.stringify({ snapshotOid }),
      },
    );
  },

  async uploadBrandAsset(
    projectId: string,
    file: File,
    role: "logo" | "font" | "media",
  ): Promise<{ asset: BrandKitAsset; brandKit: BrandKitDocument; state: ProjectBrandKitResponse }> {
    const form = new FormData();
    form.append("file", file);
    form.append("role", role);
    return requestJson<{
      asset: BrandKitAsset;
      brandKit: BrandKitDocument;
      state: ProjectBrandKitResponse;
    }>(
      `/api/cut/projects/${encodeURIComponent(projectId)}/brand-kit/assets`,
      { method: "POST", body: form },
    );
  },

  deleteBrandAsset(
    projectId: string,
    filename: string,
  ): Promise<ProjectBrandKitResponse & { ok: boolean }> {
    return requestJson<ProjectBrandKitResponse & { ok: boolean }>(
      `/api/cut/projects/${encodeURIComponent(projectId)}/brand-kit/assets/${encodeURIComponent(filename)}`,
      { method: "DELETE" },
    );
  },

  getReferenceAnalysis(projectId: string): Promise<ReferenceAnalysisResponse> {
    return requestJson<ReferenceAnalysisResponse>(
      `/api/cut/projects/${encodeURIComponent(projectId)}/reference`,
    );
  },

  analyzeReferenceVideo(projectId: string): Promise<ReferenceAnalysisResponse> {
    return requestJson<ReferenceAnalysisResponse>(
      `/api/cut/projects/${encodeURIComponent(projectId)}/reference/analyze`,
      { method: "POST" },
    );
  },

  // ── Project-Level Resources Index & Multi-Reference Videos ──

  async getProjectResources(
    projectId: string,
    etag?: string | null,
  ): Promise<{ notModified: true } | { notModified: false; data: ProjectResourcesResponse }> {
    const headers = new Headers();
    if (etag) headers.set("If-None-Match", `"${etag}"`);
    const res = await fetch(`/api/cut/projects/${encodeURIComponent(projectId)}/resources`, {
      credentials: "same-origin",
      headers,
    });
    if (res.status === 304) return { notModified: true };
    if (!res.ok) {
      reportUnauthorized("/api/cut/projects", res.status);
      throw new ApiError(res.status, `Failed to load project resources (${res.status})`);
    }
    const data = (await res.json()) as ProjectResourcesResponse;
    return { notModified: false, data };
  },

  probeProjectResources(
    projectId: string,
    paths: string[],
  ): Promise<{ probed: Record<string, ResourceMediaMeta> }> {
    return requestJson<{ probed: Record<string, ResourceMediaMeta> }>(
      `/api/cut/projects/${encodeURIComponent(projectId)}/resources/probe`,
      { method: "POST", body: JSON.stringify({ paths }) },
    );
  },

  getProjectReferences(projectId: string): Promise<ProjectReferencesResponse> {
    return requestJson<ProjectReferencesResponse>(
      `/api/cut/projects/${encodeURIComponent(projectId)}/references`,
    );
  },

  /** One file per request, so a file over the project's quota does not affect the others. */
  async uploadProjectReferences(
    projectId: string,
    files: File[],
    opts?: { roleTag?: string; notes?: string },
  ): Promise<ReferencesUploadResponse> {
    const { results, skipped } = await sendUploadBatches(batchUploads(files, { files: 1 }), (batch) => {
      const form = new FormData();
      for (const file of batch) form.append("files", file);
      if (opts?.roleTag) form.append("roleTag", opts.roleTag);
      if (opts?.notes) form.append("notes", opts.notes);
      return requestJson<ReferencesUploadResponse>(
        `/api/cut/projects/${encodeURIComponent(projectId)}/references`,
        { method: "POST", body: form },
      );
    });
    const last = results.at(-1);
    if (!last) throw new ApiError(400, "Missing 'file' or 'files' field");
    return {
      ...last,
      added: results.flatMap((r) => r.added),
      skipped: [...results.flatMap((r) => r.skipped), ...skipped],
    };
  },

  linkProjectAssetsAsReferences(
    projectId: string,
    paths: string[],
    opts?: { roleTag?: string; notes?: string },
  ): Promise<{
    references: ProjectReferenceRecord[];
    added: ProjectReferenceRecord[];
    skipped: Array<{ path: string; reason: string }>;
  }> {
    return requestJson(
      `/api/cut/projects/${encodeURIComponent(projectId)}/references/link`,
      { method: "POST", body: JSON.stringify({ paths, ...opts }) },
    );
  },

  reorderProjectReferences(
    projectId: string,
    orderedIds: string[],
  ): Promise<ProjectReferencesResponse> {
    return requestJson<ProjectReferencesResponse>(
      `/api/cut/projects/${encodeURIComponent(projectId)}/references/reorder`,
      { method: "PATCH", body: JSON.stringify({ orderedIds }) },
    );
  },

  updateProjectReference(
    projectId: string,
    refId: string,
    body: {
      label?: string;
      roleTag?: string;
      notes?: string;
      syncOffsetSec?: number;
      relinkPath?: string;
    },
  ): Promise<{ reference: ProjectReferenceRecord }> {
    return requestJson<{ reference: ProjectReferenceRecord }>(
      `/api/cut/projects/${encodeURIComponent(projectId)}/references/${encodeURIComponent(refId)}`,
      { method: "PATCH", body: JSON.stringify(body) },
    );
  },

  analyzeProjectReference(
    projectId: string,
    refId: string,
  ): Promise<{ reference: ProjectReferenceRecord }> {
    return requestJson<{ reference: ProjectReferenceRecord }>(
      `/api/cut/projects/${encodeURIComponent(projectId)}/references/${encodeURIComponent(refId)}/analyze`,
      { method: "POST" },
    );
  },

  deleteProjectReference(
    projectId: string,
    refId: string,
  ): Promise<ProjectReferencesResponse & { ok: true }> {
    return requestJson<ProjectReferencesResponse & { ok: true }>(
      `/api/cut/projects/${encodeURIComponent(projectId)}/references/${encodeURIComponent(refId)}`,
      { method: "DELETE" },
    );
  },

  // ── Global Library API ──

  listLibraryRoots(): Promise<{ roots: LibraryRootRecord[] }> {
    return requestJson<{ roots: LibraryRootRecord[] }>("/api/cut/library/roots");
  },

  mountLibraryRoot(body: {
    dir: string;
    name?: string;
    description?: string;
  }): Promise<{ root: LibraryRootRecord; scan: LibraryRescanResult }> {
    return requestJson<{ root: LibraryRootRecord; scan: LibraryRescanResult }>(
      "/api/cut/library/roots/mount",
      { method: "POST", body: JSON.stringify(body) },
    );
  },

  updateLibraryRoot(
    rootId: string,
    body: { name?: string; description?: string },
  ): Promise<{ root: LibraryRootRecord }> {
    return requestJson<{ root: LibraryRootRecord }>(
      `/api/cut/library/roots/${encodeURIComponent(rootId)}`,
      { method: "PATCH", body: JSON.stringify(body) },
    );
  },

  rescanLibraryRoot(rootId: string): Promise<{ scan: LibraryRescanResult; root: LibraryRootRecord }> {
    return requestJson<{ scan: LibraryRescanResult; root: LibraryRootRecord }>(
      `/api/cut/library/roots/${encodeURIComponent(rootId)}/rescan`,
      { method: "POST" },
    );
  },

  unmountLibraryRoot(rootId: string): Promise<{ ok: true; rootId: string }> {
    return requestJson<{ ok: true; rootId: string }>(
      `/api/cut/library/roots/${encodeURIComponent(rootId)}`,
      { method: "DELETE" },
    );
  },

  listLibraryFolders(params?: {
    rootId?: string;
    parentId?: string;
    includeEmpty?: boolean;
  }): Promise<LibraryFoldersResponse> {
    const qs = new URLSearchParams();
    if (params?.rootId) qs.set("rootId", params.rootId);
    if (params?.parentId !== undefined) qs.set("parentId", params.parentId);
    if (params?.includeEmpty === false) qs.set("includeEmpty", "false");
    const suffix = qs.toString() ? `?${qs.toString()}` : "";
    return requestJson<LibraryFoldersResponse>(`/api/cut/library/folders${suffix}`);
  },

  createLibraryFolder(body: {
    rootId?: string;
    parentId?: string | null;
    name: string;
    description?: string;
    notes?: string;
    color?: string | null;
  }): Promise<{ folder: LibraryFolderRecord }> {
    return requestJson<{ folder: LibraryFolderRecord }>("/api/cut/library/folders", {
      method: "POST",
      body: JSON.stringify(body),
    });
  },

  updateLibraryFolder(
    folderId: string,
    body: {
      name?: string;
      parentId?: string | null;
      description?: string;
      notes?: string;
      color?: string | null;
    },
  ): Promise<{ folder: LibraryFolderRecord }> {
    return requestJson<{ folder: LibraryFolderRecord }>(
      `/api/cut/library/folders/${encodeURIComponent(folderId)}`,
      { method: "PATCH", body: JSON.stringify(body) },
    );
  },

  deleteLibraryFolder(folderId: string): Promise<{ ok: true; deletedItemCount: number }> {
    return requestJson<{ ok: true; deletedItemCount: number }>(
      `/api/cut/library/folders/${encodeURIComponent(folderId)}`,
      { method: "DELETE" },
    );
  },

  searchLibraryItems(query: LibrarySearchQuery = {}): Promise<LibrarySearchResponse> {
    const qs = new URLSearchParams();
    if (query.query) qs.set("query", query.query);
    if (query.rootId) qs.set("rootId", query.rootId);
    if (query.folderId !== undefined) {
      qs.set("folderId", query.folderId === null ? "__root__" : query.folderId);
    }
    if (query.recursive === false) qs.set("recursive", "false");
    if (query.kind && query.kind !== "all") qs.set("kind", query.kind);
    if (query.tags && query.tags.length > 0) qs.set("tags", query.tags.join(","));
    if (typeof query.minDuration === "number") qs.set("minDuration", String(query.minDuration));
    if (typeof query.maxDuration === "number") qs.set("maxDuration", String(query.maxDuration));
    if (query.aspectRatio) qs.set("aspectRatio", query.aspectRatio);
    if (query.status && query.status !== "all") qs.set("status", query.status);
    if (query.sortBy) qs.set("sortBy", query.sortBy);
    if (query.sortDir) qs.set("sortDir", query.sortDir);
    if (typeof query.limit === "number") qs.set("limit", String(query.limit));
    if (typeof query.offset === "number") qs.set("offset", String(query.offset));
    const suffix = qs.toString() ? `?${qs.toString()}` : "";
    return requestJson<LibrarySearchResponse>(`/api/cut/library/items${suffix}`);
  },

  async uploadLibraryFiles(input: {
    files: File[];
    folderId?: string | null;
    description?: string;
    tags?: string[];
    kind?: LibraryAssetKind;
  }): Promise<{ items: LibraryItemRecord[]; skipped: Array<{ filename: string; reason: string }> }> {
    const { results, skipped } = await sendUploadBatches(batchUploads(input.files), (batch) => {
      const form = new FormData();
      for (const file of batch) form.append("files", file);
      if (input.folderId) form.append("folderId", input.folderId);
      if (input.description) form.append("description", input.description);
      if (input.tags && input.tags.length > 0) form.append("tags", JSON.stringify(input.tags));
      if (input.kind) form.append("kind", input.kind);
      return requestJson<{ items: LibraryItemRecord[]; skipped: UploadSkip[] }>(
        "/api/cut/library/items/upload",
        { method: "POST", body: form },
      );
    });
    return {
      items: results.flatMap((r) => r.items),
      skipped: [...results.flatMap((r) => r.skipped), ...skipped],
    };
  },

  getLibraryItem(itemId: string): Promise<{ item: LibraryItemRecord }> {
    return requestJson<{ item: LibraryItemRecord }>(
      `/api/cut/library/items/${encodeURIComponent(itemId)}`,
    );
  },

  updateLibraryItem(
    itemId: string,
    body: {
      title?: string;
      description?: string;
      tags?: string[];
      addTags?: string[];
      removeTags?: string[];
      notes?: string;
      defaultRoleTag?: string;
      kind?: LibraryAssetKind;
      folderId?: string | null;
    },
  ): Promise<{ item: LibraryItemRecord }> {
    return requestJson<{ item: LibraryItemRecord }>(
      `/api/cut/library/items/${encodeURIComponent(itemId)}`,
      { method: "PATCH", body: JSON.stringify(body) },
    );
  },

  deleteLibraryItem(itemId: string): Promise<{ ok: true; itemId: string }> {
    return requestJson<{ ok: true; itemId: string }>(
      `/api/cut/library/items/${encodeURIComponent(itemId)}`,
      { method: "DELETE" },
    );
  },

  importLibraryItemToProject(
    itemId: string,
    body: {
      projectId: string;
      target?: LibraryImportTarget;
      destSubdir?: string;
      filename?: string;
      importMode?: LibraryImportMode;
      roleTag?: string;
      notes?: string;
    },
  ): Promise<LibraryImportResult> {
    return requestJson<LibraryImportResult>(
      `/api/cut/library/items/${encodeURIComponent(itemId)}/import`,
      { method: "POST", body: JSON.stringify(body) },
    );
  },

  /** Links many library items into a project in one request (hard links, no extra disk space). */
  importLibraryItemsToProject(body: {
    itemIds: string[];
    projectId: string;
    target?: LibraryImportTarget;
  }): Promise<LibraryBatchImportResult> {
    return requestJson<LibraryBatchImportResult>("/api/cut/library/import-batch", {
      method: "POST",
      body: JSON.stringify(body),
    });
  },

  saveProjectFileToLibrary(body: {
    projectId: string;
    projectPath: string;
    folderId?: string | null;
    title?: string;
    description?: string;
    tags?: string[];
    notes?: string;
    kind?: LibraryAssetKind;
  }): Promise<{ item: LibraryItemRecord }> {
    return requestJson<{ item: LibraryItemRecord }>("/api/cut/library/save-from-project", {
      method: "POST",
      body: JSON.stringify(body),
    });
  },

  auditLibrary(params?: { rootId?: string; sampleLimit?: number }): Promise<LibraryAuditReport> {
    const qs = new URLSearchParams();
    if (params?.rootId) qs.set("rootId", params.rootId);
    if (typeof params?.sampleLimit === "number") qs.set("sampleLimit", String(params.sampleLimit));
    const suffix = qs.toString() ? `?${qs.toString()}` : "";
    return requestJson<LibraryAuditReport>(`/api/cut/library/audit${suffix}`);
  },

  batchOrganizeLibraryItems(body: {
    itemIds?: string[];
    folderId?: string | null;
    addTags?: string[];
    removeTags?: string[];
    setTags?: string[];
    kind?: LibraryAssetKind;
    defaultRoleTag?: string;
    patches?: LibraryBatchOrganizePatch[];
  }): Promise<LibraryBatchOrganizeResult> {
    return requestJson<LibraryBatchOrganizeResult>("/api/cut/library/items/batch-organize", {
      method: "POST",
      body: JSON.stringify(body),
    });
  },

  getLibraryMcpSnippet(): Promise<{
    serverName: string;
    scope: string;
    mcpCliPath: string;
    serverUrl: string;
    snippet: Record<string, unknown>;
  }> {
    return requestJson("/api/cut/library/mcp-snippet");
  },

  getAppMcpSnippet(): Promise<AppMcpSnippetResponse> {
    return requestJson<AppMcpSnippetResponse>("/api/cut/mcp/app-snippet");
  },
};
