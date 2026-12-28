import type {
  AgentProviderId,
  AgentStatusInfo,
  AgentStreamEvent,
  AgentTurn,
  AnnotationUploadResponse,
  AuthStatusResponse,
  BrandKitAsset,
  BrandKitDocument,
  ChatSession,
  ContextMention,
  CreateProjectRequest,
  FsBrowseResponse,
  ImportProjectRequest,
  ImportTranscriptRequest,
  LoginResponse,
  McpBridgeStatus,
  PatchTranscriptRequest,
  PendingEditKind,
  PendingVideoEdit,
  PermissionDecision,
  PermissionRequestPayload,
  ProjectMediaAsset,
  ProjectRecord,
  ProjectTranscriptResponse,
  QueuedTurnItem,
  ReferenceAnalysisResponse,
  ReferenceUploadResponse,
  SendMessageRequest,
  SettingsResponse,
  SkillDetail,
  SkillInfo,
  SkillLintReport,
  TranscribeMediaRequest,
  UpdateBrandKitRequest,
  UpdateProjectRequest,
  UpdateSettingsRequest,
  UpsertSkillRequest,
  WsTicketResponse,
} from "@cut/shared";

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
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
    const errMsg =
      data && typeof data === "object" && "error" in data && typeof data.error === "string"
        ? data.error
        : `Request failed (${res.status})`;
    throw new ApiError(res.status, errMsg);
  }

  return data as T;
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
  ): Promise<{ ok: boolean; rolledBackTurnIds?: string[]; turns?: AgentTurn[] }> {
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

  getBrandKit(projectId: string): Promise<{ brandKit: BrandKitDocument }> {
    return requestJson<{ brandKit: BrandKitDocument }>(
      `/api/cut/projects/${encodeURIComponent(projectId)}/brand-kit`,
    );
  },

  saveBrandKit(
    projectId: string,
    body: UpdateBrandKitRequest,
  ): Promise<{ brandKit: BrandKitDocument }> {
    return requestJson<{ brandKit: BrandKitDocument }>(
      `/api/cut/projects/${encodeURIComponent(projectId)}/brand-kit`,
      {
        method: "PUT",
        body: JSON.stringify(body),
      },
    );
  },

  async uploadBrandAsset(
    projectId: string,
    file: File,
    role: "logo" | "font" | "media",
  ): Promise<{ asset: BrandKitAsset; brandKit: BrandKitDocument }> {
    const form = new FormData();
    form.append("file", file);
    form.append("role", role);
    return requestJson<{ asset: BrandKitAsset; brandKit: BrandKitDocument }>(
      `/api/cut/projects/${encodeURIComponent(projectId)}/brand-kit/assets`,
      { method: "POST", body: form },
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
};
