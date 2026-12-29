import { randomBytes, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  createDefaultLocalProfile,
  DEFAULT_LOCAL_PROFILE_ID,
  normalizeRemoteUrl,
  validateSshConfig,
  type DesktopSaveProfileInput,
  type DesktopWorkstationProfile,
} from "@cut/shared";

interface StoredWorkstationsFile {
  version: 1;
  activeProfileId: string;
  profiles: DesktopWorkstationProfile[];
}

export interface TokenLookup {
  hasToken(profileId: string): boolean;
  setToken(profileId: string, token: string): void;
  clearToken(profileId: string): void;
}

function atomicWriteJson(filePath: string, data: unknown): void {
  mkdirSync(dirname(filePath), { recursive: true, mode: 0o700 });
  const tmpPath = `${filePath}.tmp.${process.pid}.${randomBytes(4).toString("hex")}`;
  writeFileSync(tmpPath, JSON.stringify(data, null, 2) + "\n", { mode: 0o600 });
  try {
    renameSync(tmpPath, filePath);
  } catch (err) {
    try {
      rmSync(tmpPath, { force: true });
    } catch {
      // ignore cleanup error
    }
    throw err;
  }
}

export class ProfileStore {
  readonly filePath: string;
  private activeProfileId: string = DEFAULT_LOCAL_PROFILE_ID;
  private profiles: DesktopWorkstationProfile[] = [createDefaultLocalProfile()];

  constructor(
    userDataDir: string,
    private readonly tokenLookup?: TokenLookup,
  ) {
    this.filePath = join(userDataDir, "workstations.json");
    this.load();
  }

  private sanitizeLoadedProfile(raw: unknown): DesktopWorkstationProfile | null {
    if (!raw || typeof raw !== "object") return null;
    const rec = raw as Record<string, unknown>;
    const id = typeof rec.id === "string" ? rec.id.trim() : "";
    const name = typeof rec.name === "string" ? rec.name.trim() : "";
    const mode = rec.mode;
    if (!id || !name) return null;
    if (mode !== "local" && mode !== "remote" && mode !== "ssh") return null;

    if (id === DEFAULT_LOCAL_PROFILE_ID || mode === "local") {
      const portRaw = typeof rec.preferredLocalPort === "number" ? rec.preferredLocalPort : 0;
      const preferredLocalPort =
        Number.isInteger(portRaw) && portRaw >= 0 && portRaw <= 65535 ? portRaw : 0;
      return {
        id: id === DEFAULT_LOCAL_PROFILE_ID ? DEFAULT_LOCAL_PROFILE_ID : id,
        name: name || "本机引擎 (Mac)",
        mode: "local",
        preferredLocalPort,
        hasSavedToken: this.tokenLookup ? this.tokenLookup.hasToken(id) : Boolean(rec.hasSavedToken),
        autoDownloadRenders:
          typeof rec.autoDownloadRenders === "boolean" ? rec.autoDownloadRenders : true,
        ...(typeof rec.rendersDownloadDir === "string" && rec.rendersDownloadDir.trim()
          ? { rendersDownloadDir: rec.rendersDownloadDir.trim() }
          : {}),
        lastConnectedAt: typeof rec.lastConnectedAt === "number" ? rec.lastConnectedAt : null,
        ...(id === DEFAULT_LOCAL_PROFILE_ID ? { builtin: true } : {}),
      };
    }

    if (mode === "remote") {
      if (typeof rec.remoteUrl !== "string") return null;
      const norm = normalizeRemoteUrl(rec.remoteUrl);
      if (!norm.ok) return null;
      return {
        id,
        name,
        mode: "remote",
        remoteUrl: norm.url,
        hasSavedToken: this.tokenLookup ? this.tokenLookup.hasToken(id) : Boolean(rec.hasSavedToken),
        autoDownloadRenders:
          typeof rec.autoDownloadRenders === "boolean" ? rec.autoDownloadRenders : true,
        ...(typeof rec.rendersDownloadDir === "string" && rec.rendersDownloadDir.trim()
          ? { rendersDownloadDir: rec.rendersDownloadDir.trim() }
          : {}),
        lastConnectedAt: typeof rec.lastConnectedAt === "number" ? rec.lastConnectedAt : null,
      };
    }

    const sshCheck = validateSshConfig(rec.ssh as Record<string, unknown>);
    if (!sshCheck.ok) return null;
    return {
      id,
      name,
      mode: "ssh",
      ssh: sshCheck.config,
      hasSavedToken: this.tokenLookup ? this.tokenLookup.hasToken(id) : Boolean(rec.hasSavedToken),
      autoDownloadRenders:
        typeof rec.autoDownloadRenders === "boolean" ? rec.autoDownloadRenders : true,
      ...(typeof rec.rendersDownloadDir === "string" && rec.rendersDownloadDir.trim()
        ? { rendersDownloadDir: rec.rendersDownloadDir.trim() }
        : {}),
      lastConnectedAt: typeof rec.lastConnectedAt === "number" ? rec.lastConnectedAt : null,
    };
  }

  private load(): void {
    const defaultLocal = createDefaultLocalProfile();
    if (!existsSync(this.filePath)) {
      this.activeProfileId = DEFAULT_LOCAL_PROFILE_ID;
      this.profiles = [defaultLocal];
      this.save();
      return;
    }

    try {
      const parsed = JSON.parse(readFileSync(this.filePath, "utf8")) as Partial<StoredWorkstationsFile>;
      const list = Array.isArray(parsed.profiles) ? parsed.profiles : [];
      const sanitized: DesktopWorkstationProfile[] = [];
      const seenIds = new Set<string>();

      for (const item of list) {
        const clean = this.sanitizeLoadedProfile(item);
        if (clean && !seenIds.has(clean.id)) {
          seenIds.add(clean.id);
          sanitized.push(clean);
        }
      }

      if (!seenIds.has(DEFAULT_LOCAL_PROFILE_ID)) {
        sanitized.unshift(defaultLocal);
      } else {
        // Ensure built-in local profile has builtin: true
        const idx = sanitized.findIndex((p) => p.id === DEFAULT_LOCAL_PROFILE_ID);
        if (idx >= 0) {
          sanitized[idx] = { ...sanitized[idx], builtin: true, mode: "local" };
        }
      }

      this.profiles = sanitized;
      const requestedActive =
        typeof parsed.activeProfileId === "string" ? parsed.activeProfileId : DEFAULT_LOCAL_PROFILE_ID;
      this.activeProfileId = this.profiles.some((p) => p.id === requestedActive)
        ? requestedActive
        : DEFAULT_LOCAL_PROFILE_ID;
    } catch {
      this.activeProfileId = DEFAULT_LOCAL_PROFILE_ID;
      this.profiles = [defaultLocal];
    }
  }

  private save(): void {
    const payload: StoredWorkstationsFile = {
      version: 1,
      activeProfileId: this.activeProfileId,
      profiles: this.profiles,
    };
    atomicWriteJson(this.filePath, payload);
  }

  private refreshTokenFlag(profile: DesktopWorkstationProfile): DesktopWorkstationProfile {
    if (!this.tokenLookup) return { ...profile };
    return {
      ...profile,
      hasSavedToken: this.tokenLookup.hasToken(profile.id),
    };
  }

  listProfiles(): DesktopWorkstationProfile[] {
    return this.profiles.map((p) => this.refreshTokenFlag(p));
  }

  getActiveProfileId(): string {
    return this.activeProfileId;
  }

  getProfile(profileId: string): DesktopWorkstationProfile | null {
    const found = this.profiles.find((p) => p.id === profileId);
    return found ? this.refreshTokenFlag(found) : null;
  }

  getActiveProfile(): DesktopWorkstationProfile {
    return (
      this.getProfile(this.activeProfileId) ??
      this.getProfile(DEFAULT_LOCAL_PROFILE_ID) ??
      createDefaultLocalProfile()
    );
  }

  setActiveProfile(profileId: string): DesktopWorkstationProfile {
    const target = this.profiles.find((p) => p.id === profileId);
    if (!target) {
      throw new Error(`工作站配置不存在: ${profileId}`);
    }
    this.activeProfileId = target.id;
    this.save();
    return this.refreshTokenFlag(target);
  }

  updateLastConnected(profileId: string, timestamp = Date.now()): void {
    const idx = this.profiles.findIndex((p) => p.id === profileId);
    if (idx < 0) return;
    this.profiles[idx] = {
      ...this.profiles[idx],
      lastConnectedAt: timestamp,
    };
    this.save();
  }

  saveProfile(input: DesktopSaveProfileInput): DesktopWorkstationProfile {
    if (!input || typeof input !== "object") {
      throw new Error("无效的工作站配置");
    }

    const existingIdx = input.id ? this.profiles.findIndex((p) => p.id === input.id) : -1;
    const existing = existingIdx >= 0 ? this.profiles[existingIdx] : undefined;
    const isBuiltinLocal = existing?.id === DEFAULT_LOCAL_PROFILE_ID || input.id === DEFAULT_LOCAL_PROFILE_ID;

    const name = typeof input.name === "string" ? input.name.trim() : "";
    if (!name) {
      throw new Error("工作站名称不能为空");
    }

    const mode = isBuiltinLocal ? "local" : input.mode;
    if (mode !== "local" && mode !== "remote" && mode !== "ssh") {
      throw new Error(`不支持的连接模式: ${String(input.mode)}`);
    }

    const id = existing?.id ?? (input.id?.trim() || `ws-${randomUUID().slice(0, 8)}`);
    const autoDownloadRenders =
      typeof input.autoDownloadRenders === "boolean"
        ? input.autoDownloadRenders
        : existing?.autoDownloadRenders ?? true;

    const rendersDownloadDir =
      input.rendersDownloadDir !== undefined
        ? input.rendersDownloadDir.trim() || undefined
        : existing?.rendersDownloadDir;

    let nextProfile: DesktopWorkstationProfile;

    if (mode === "local") {
      const portRaw =
        input.preferredLocalPort !== undefined
          ? Number(input.preferredLocalPort)
          : existing?.preferredLocalPort ?? 0;
      if (!Number.isInteger(portRaw) || portRaw < 0 || portRaw > 65535) {
        throw new Error("本地端口必须是 0 到 65535 之间的整数");
      }
      nextProfile = {
        id,
        name,
        mode: "local",
        preferredLocalPort: portRaw,
        hasSavedToken: existing?.hasSavedToken ?? false,
        autoDownloadRenders,
        ...(rendersDownloadDir ? { rendersDownloadDir } : {}),
        lastConnectedAt: existing?.lastConnectedAt ?? null,
        ...(isBuiltinLocal ? { builtin: true } : {}),
      };
    } else if (mode === "remote") {
      const norm = normalizeRemoteUrl(input.remoteUrl ?? "");
      if (!norm.ok) {
        throw new Error(norm.error);
      }
      nextProfile = {
        id,
        name,
        mode: "remote",
        remoteUrl: norm.url,
        hasSavedToken: existing?.hasSavedToken ?? false,
        autoDownloadRenders,
        ...(rendersDownloadDir ? { rendersDownloadDir } : {}),
        lastConnectedAt: existing?.lastConnectedAt ?? null,
      };
    } else {
      const sshRes = validateSshConfig(input.ssh);
      if (!sshRes.ok) {
        throw new Error(sshRes.error);
      }
      nextProfile = {
        id,
        name,
        mode: "ssh",
        ssh: sshRes.config,
        hasSavedToken: existing?.hasSavedToken ?? false,
        autoDownloadRenders,
        ...(rendersDownloadDir ? { rendersDownloadDir } : {}),
        lastConnectedAt: existing?.lastConnectedAt ?? null,
      };
    }

    if (this.tokenLookup && input.authToken !== undefined) {
      const trimmed = input.authToken.trim();
      if (trimmed === "") {
        this.tokenLookup.clearToken(id);
        nextProfile.hasSavedToken = false;
      } else {
        this.tokenLookup.setToken(id, trimmed);
        nextProfile.hasSavedToken = true;
      }
    } else if (this.tokenLookup) {
      nextProfile.hasSavedToken = this.tokenLookup.hasToken(id);
    }

    if (existingIdx >= 0) {
      this.profiles[existingIdx] = nextProfile;
    } else {
      this.profiles.push(nextProfile);
    }

    this.save();
    return this.refreshTokenFlag(nextProfile);
  }

  deleteProfile(profileId: string): boolean {
    if (profileId === DEFAULT_LOCAL_PROFILE_ID) {
      throw new Error("内置本机引擎配置不能删除");
    }
    const idx = this.profiles.findIndex((p) => p.id === profileId);
    if (idx < 0) return false;
    if (this.profiles[idx]?.builtin) {
      throw new Error("内置配置不能删除");
    }

    this.profiles.splice(idx, 1);
    if (this.tokenLookup) {
      this.tokenLookup.clearToken(profileId);
    }
    if (this.activeProfileId === profileId) {
      this.activeProfileId = DEFAULT_LOCAL_PROFILE_ID;
    }
    this.save();
    return true;
  }
}
