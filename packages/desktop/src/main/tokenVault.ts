import {
  createCipheriv,
  createDecipheriv,
  randomBytes,
} from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import type { DesktopTokenEncryptionMode } from "@cut/shared";

export interface SafeStorageLike {
  isEncryptionAvailable(): boolean;
  encryptString(plainText: string): Buffer;
  decryptString(encrypted: Buffer): string;
}

interface StoredVaultEntry {
  mode: DesktopTokenEncryptionMode;
  data: string;
  updatedAt: number;
}

interface StoredVaultFile {
  version: 1;
  tokens: Record<string, StoredVaultEntry>;
}

interface AesGcmPayload {
  alg: "aes-256-gcm";
  iv: string;
  tag: string;
  ct: string;
}

function getElectronSafeStorage(): SafeStorageLike | null {
  try {
    const req = typeof require === "function" ? require : createRequire(process.cwd() + "/package.json");
    const mod = req("electron") as unknown;
    if (mod && typeof mod === "object" && "safeStorage" in mod) {
      return (mod as { safeStorage: SafeStorageLike }).safeStorage;
    }
  } catch {
    // Not inside Electron main process
  }
  return null;
}

function atomicWriteSecretFile(filePath: string, content: string | Buffer): void {
  mkdirSync(dirname(filePath), { recursive: true, mode: 0o700 });
  const tmpPath = `${filePath}.tmp.${process.pid}.${randomBytes(4).toString("hex")}`;
  writeFileSync(tmpPath, content, { mode: 0o600 });
  try {
    chmodSync(tmpPath, 0o600);
  } catch {
    // ignore if unsupported
  }
  try {
    renameSync(tmpPath, filePath);
    try {
      chmodSync(filePath, 0o600);
    } catch {
      // ignore
    }
  } catch (err) {
    try {
      rmSync(tmpPath, { force: true });
    } catch {
      // ignore
    }
    throw err;
  }
}

export interface TokenVaultOptions {
  safeStorage?: SafeStorageLike | null;
}

export class TokenVault {
  readonly vaultPath: string;
  readonly fallbackKeyPath: string;
  private readonly safeStorage: SafeStorageLike | null;
  private entries: Record<string, StoredVaultEntry> = {};

  constructor(
    private readonly userDataDir: string,
    options: TokenVaultOptions = {},
  ) {
    this.vaultPath = join(userDataDir, "tokens.vault.json");
    this.fallbackKeyPath = join(userDataDir, ".vault.key");
    this.safeStorage =
      options.safeStorage !== undefined ? options.safeStorage : getElectronSafeStorage();
    this.load();
  }

  getEncryptionMode(): DesktopTokenEncryptionMode {
    try {
      if (this.safeStorage && this.safeStorage.isEncryptionAvailable()) {
        return "safestorage";
      }
    } catch {
      // fall through
    }
    return "fallback";
  }

  private load(): void {
    if (!existsSync(this.vaultPath)) {
      this.entries = {};
      return;
    }
    try {
      const raw = JSON.parse(readFileSync(this.vaultPath, "utf8")) as Partial<StoredVaultFile>;
      if (raw && typeof raw.tokens === "object" && raw.tokens !== null) {
        const clean: Record<string, StoredVaultEntry> = {};
        for (const [k, v] of Object.entries(raw.tokens)) {
          if (
            v &&
            typeof v === "object" &&
            (v.mode === "safestorage" || v.mode === "fallback") &&
            typeof v.data === "string"
          ) {
            clean[k] = {
              mode: v.mode,
              data: v.data,
              updatedAt: typeof v.updatedAt === "number" ? v.updatedAt : Date.now(),
            };
          }
        }
        this.entries = clean;
      }
    } catch {
      this.entries = {};
    }
  }

  private save(): void {
    const payload: StoredVaultFile = {
      version: 1,
      tokens: this.entries,
    };
    atomicWriteSecretFile(this.vaultPath, JSON.stringify(payload, null, 2) + "\n");
  }

  private loadOrCreateFallbackKey(): Buffer {
    if (existsSync(this.fallbackKeyPath)) {
      const hex = readFileSync(this.fallbackKeyPath, "utf8").trim();
      const key = Buffer.from(hex, "hex");
      if (key.length === 32) {
        return key;
      }
    }
    const key = randomBytes(32);
    atomicWriteSecretFile(this.fallbackKeyPath, key.toString("hex") + "\n");
    return key;
  }

  private readExistingFallbackKey(): Buffer {
    if (!existsSync(this.fallbackKeyPath)) {
      throw new Error("Vault fallback key missing");
    }
    const hex = readFileSync(this.fallbackKeyPath, "utf8").trim();
    const key = Buffer.from(hex, "hex");
    if (key.length !== 32) {
      throw new Error("Vault fallback key invalid");
    }
    return key;
  }

  private encryptWithFallback(plainText: string): string {
    const key = this.loadOrCreateFallbackKey();
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", key, iv);
    const ciphertext = Buffer.concat([cipher.update(plainText, "utf8"), cipher.final()]);
    const tag = cipher.getAuthTag();
    const payload: AesGcmPayload = {
      alg: "aes-256-gcm",
      iv: iv.toString("base64"),
      tag: tag.toString("base64"),
      ct: ciphertext.toString("base64"),
    };
    return JSON.stringify(payload);
  }

  private decryptWithFallback(encoded: string): string {
    let parsed: AesGcmPayload;
    try {
      parsed = JSON.parse(encoded) as AesGcmPayload;
    } catch {
      throw new Error("Token vault payload corrupted (invalid JSON)");
    }
    if (
      !parsed ||
      parsed.alg !== "aes-256-gcm" ||
      typeof parsed.iv !== "string" ||
      typeof parsed.tag !== "string" ||
      typeof parsed.ct !== "string"
    ) {
      throw new Error("Token vault payload corrupted (invalid envelope)");
    }

    const key = this.readExistingFallbackKey();
    const iv = Buffer.from(parsed.iv, "base64");
    const tag = Buffer.from(parsed.tag, "base64");
    const ct = Buffer.from(parsed.ct, "base64");
    if (iv.length !== 12 || tag.length !== 16) {
      throw new Error("Token vault payload corrupted (invalid IV or auth tag)");
    }

    const decipher = createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAuthTag(tag);
    const plain = Buffer.concat([decipher.update(ct), decipher.final()]);
    return plain.toString("utf8");
  }

  setToken(profileId: string, token: string): void {
    const clean = token.trim();
    if (!clean) {
      this.clearToken(profileId);
      return;
    }

    const mode = this.getEncryptionMode();
    let encryptedData: string;

    if (mode === "safestorage" && this.safeStorage) {
      encryptedData = this.safeStorage.encryptString(clean).toString("base64");
    } else {
      encryptedData = this.encryptWithFallback(clean);
    }

    this.entries[profileId] = {
      mode,
      data: encryptedData,
      updatedAt: Date.now(),
    };
    this.save();
  }

  hasToken(profileId: string): boolean {
    return Boolean(this.entries[profileId]?.data);
  }

  getToken(profileId: string): string | null {
    const entry = this.entries[profileId];
    if (!entry) return null;

    if (entry.mode === "safestorage") {
      if (!this.safeStorage || !this.safeStorage.isEncryptionAvailable()) {
        throw new Error("OS SafeStorage unavailable to decrypt stored token");
      }
      const decrypted = this.safeStorage.decryptString(Buffer.from(entry.data, "base64"));
      return decrypted || null;
    }

    const decrypted = this.decryptWithFallback(entry.data);
    return decrypted || null;
  }

  getTokenSafe(profileId: string): string | null {
    try {
      return this.getToken(profileId);
    } catch {
      return null;
    }
  }

  clearToken(profileId: string): void {
    if (!(profileId in this.entries)) return;
    delete this.entries[profileId];
    this.save();
  }
}
