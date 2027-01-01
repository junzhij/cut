import { isSandboxEnabled } from "@cut/agent-bridge";
import type { Database } from "bun:sqlite";
import type {
  LocalToolsStatus,
  SettingsResponse,
  ToolRehearsalMode,
  UpdateSettingsRequest,
} from "@cut/shared";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { dirname, join } from "node:path";
import { decryptAesGcm, encryptAesGcm } from "../auth/crypto.js";
import { defaultCutHomeDir } from "./client.js";

interface SettingsRow {
  key: string;
  value_encrypted: string;
  iv: string;
  updated_at: number;
}

const KEY_KEYS = {
  anthropicApiKey: "anthropic_api_key",
  openaiApiKey: "openai_api_key",
  geminiApiKey: "gemini_api_key",
  heygenApiKey: "heygen_api_key",
} as const;

const PREF_DEFAULT_AGENT = "pref_default_agent";
const PREF_THEME = "pref_theme";
const PREF_LOCALE = "pref_locale";
const PREF_REHEARSAL_MODE = "pref_rehearsal_mode";

export function resolveSettingsKeyFile(overridePath?: string): string {
  if (overridePath) return overridePath;
  if (process.env.CUT_SETTINGS_KEY_FILE) return process.env.CUT_SETTINGS_KEY_FILE;
  return join(defaultCutHomeDir(), "settings.key");
}

function loadOrCreateMasterKey(keyFilePath: string): Buffer {
  if (existsSync(keyFilePath)) {
    const hex = readFileSync(keyFilePath, "utf8").trim();
    if (/^[0-9a-fA-F]{64}$/.test(hex)) {
      return Buffer.from(hex, "hex");
    }
  }
  mkdirSync(dirname(keyFilePath), { recursive: true, mode: 0o700 });
  const key = randomBytes(32);
  writeFileSync(keyFilePath, key.toString("hex") + "\n", { mode: 0o600 });
  try {
    chmodSync(keyFilePath, 0o600);
  } catch {
    // ignore on platforms without chmod
  }
  return key;
}

export class SettingsRepo {
  private readonly key: Buffer;

  constructor(
    private readonly db: Database,
    settingsKeyFile?: string,
  ) {
    this.key = loadOrCreateMasterKey(resolveSettingsKeyFile(settingsKeyFile));
  }

  private setEncrypted(key: string, plaintext: string): void {
    const { encrypted, iv } = encryptAesGcm(plaintext, this.key);
    this.db
      .query(
        `INSERT INTO settings (key, value_encrypted, iv, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET
           value_encrypted = excluded.value_encrypted,
           iv = excluded.iv,
           updated_at = excluded.updated_at`,
      )
      .run(key, encrypted, iv, Date.now());
  }

  private deleteKey(key: string): void {
    this.db.query("DELETE FROM settings WHERE key = ?").run(key);
  }

  private getDecrypted(key: string): string | null {
    const row = this.db
      .query<SettingsRow, [string]>("SELECT * FROM settings WHERE key = ?")
      .get(key);
    if (!row) return null;
    try {
      return decryptAesGcm(row.value_encrypted, row.iv, this.key);
    } catch {
      return null;
    }
  }

  private hasKey(key: string): boolean {
    const val = this.getDecrypted(key);
    return typeof val === "string" && val.length > 0;
  }

  getRehearsalMode(): ToolRehearsalMode {
    return this.getDecrypted(PREF_REHEARSAL_MODE) === "approve" ? "approve" : "turbo";
  }

  setRehearsalMode(mode: ToolRehearsalMode): void {
    if (mode !== this.getRehearsalMode()) this.setEncrypted(PREF_REHEARSAL_MODE, mode);
  }

  getPublicSettings(localTools: LocalToolsStatus): SettingsResponse {
    const storedDefault = this.getDecrypted(PREF_DEFAULT_AGENT);
    const sandboxEnabled = isSandboxEnabled();
    const defaultAgent =
      storedDefault && (storedDefault !== "sandbox" || sandboxEnabled)
        ? storedDefault
        : sandboxEnabled && process.env.NODE_ENV === "test"
          ? "sandbox"
          : "claude";
    const rawTheme = this.getDecrypted(PREF_THEME);
    const theme = rawTheme === "paper" ? "paper" : "dark";
    const rawLocale = this.getDecrypted(PREF_LOCALE);
    const locale = rawLocale === "en" ? "en" : "zh-CN";
    return {
      anthropicApiKeySet: this.hasKey(KEY_KEYS.anthropicApiKey) || Boolean(process.env.ANTHROPIC_API_KEY),
      openaiApiKeySet: this.hasKey(KEY_KEYS.openaiApiKey) || Boolean(process.env.OPENAI_API_KEY),
      geminiApiKeySet: this.hasKey(KEY_KEYS.geminiApiKey) || Boolean(process.env.GEMINI_API_KEY),
      heygenApiKeySet: this.hasKey(KEY_KEYS.heygenApiKey) || Boolean(process.env.HEYGEN_API_KEY),
      defaultAgent,
      theme,
      locale,
      localTools,
    };
  }

  update(patch: UpdateSettingsRequest): void {
    const applyKey = (prop: keyof typeof KEY_KEYS, value: string | null | undefined) => {
      if (value === undefined) return;
      const dbKey = KEY_KEYS[prop];
      if (value === null || value.trim() === "") {
        this.deleteKey(dbKey);
      } else {
        this.setEncrypted(dbKey, value.trim());
      }
    };

    applyKey("anthropicApiKey", patch.anthropicApiKey);
    applyKey("openaiApiKey", patch.openaiApiKey);
    applyKey("geminiApiKey", patch.geminiApiKey);
    applyKey("heygenApiKey", patch.heygenApiKey);

    if (patch.defaultAgent !== undefined) {
      this.setEncrypted(PREF_DEFAULT_AGENT, patch.defaultAgent);
    }
    if (patch.theme === "dark" || patch.theme === "paper") {
      this.setEncrypted(PREF_THEME, patch.theme);
    }
    if (patch.locale === "zh-CN" || patch.locale === "en") {
      this.setEncrypted(PREF_LOCALE, patch.locale);
    }
  }

  getDecryptedEnvOverrides(): Record<string, string> {
    const env: Record<string, string> = {};
    const anthropic = this.getDecrypted(KEY_KEYS.anthropicApiKey);
    if (anthropic) env.ANTHROPIC_API_KEY = anthropic;
    const openai = this.getDecrypted(KEY_KEYS.openaiApiKey);
    if (openai) env.OPENAI_API_KEY = openai;
    const gemini = this.getDecrypted(KEY_KEYS.geminiApiKey);
    if (gemini) env.GEMINI_API_KEY = gemini;
    const heygen = this.getDecrypted(KEY_KEYS.heygenApiKey);
    if (heygen) env.HEYGEN_API_KEY = heygen;
    return env;
  }
}
