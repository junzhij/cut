import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TokenVault, type SafeStorageLike } from "../main/tokenVault.js";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "cut-desktop-vault-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("TokenVault", () => {
  test("encrypts and decrypts with OS SafeStorage when available", () => {
    const dir = makeTempDir();
    const mockSafeStorage: SafeStorageLike = {
      isEncryptionAvailable: () => true,
      encryptString: (plain) => Buffer.from(`MOCK_ENC:${plain}`, "utf8"),
      decryptString: (buf) => {
        const s = buf.toString("utf8");
        if (!s.startsWith("MOCK_ENC:")) throw new Error("Tampered SafeStorage blob");
        return s.slice("MOCK_ENC:".length);
      },
    };

    const vault = new TokenVault(dir, { safeStorage: mockSafeStorage });
    expect(vault.getEncryptionMode()).toBe("safestorage");

    vault.setToken("remote-1", "tok_live_abc123");
    expect(vault.hasToken("remote-1")).toBe(true);
    expect(vault.getToken("remote-1")).toBe("tok_live_abc123");

    const rawFile = readFileSync(vault.vaultPath, "utf8");
    expect(rawFile).not.toContain("tok_live_abc123");

    const reloaded = new TokenVault(dir, { safeStorage: mockSafeStorage });
    expect(reloaded.getToken("remote-1")).toBe("tok_live_abc123");

    reloaded.setToken("remote-1", "");
    expect(reloaded.hasToken("remote-1")).toBe(false);
    expect(reloaded.getToken("remote-1")).toBeNull();
  });

  test("falls back to AES-256-GCM with 0600 key and rejects tampered ciphertext", () => {
    const dir = makeTempDir();
    const vault = new TokenVault(dir, { safeStorage: null });
    expect(vault.getEncryptionMode()).toBe("fallback");

    vault.setToken("ssh-1", "master-secret-xyz");
    expect(vault.getToken("ssh-1")).toBe("master-secret-xyz");

    // Check permissions on POSIX
    const keyMode = statSync(vault.fallbackKeyPath).mode & 0o777;
    const vaultMode = statSync(vault.vaultPath).mode & 0o777;
    expect(keyMode).toBe(0o600);
    expect(vaultMode).toBe(0o600);

    const rawText = readFileSync(vault.vaultPath, "utf8");
    expect(rawText).not.toContain("master-secret-xyz");

    // Tamper with ciphertext
    const parsed = JSON.parse(rawText) as {
      version: number;
      tokens: Record<string, { mode: string; data: string; updatedAt: number }>;
    };
    const inner = JSON.parse(parsed.tokens["ssh-1"]!.data) as {
      alg: string;
      iv: string;
      tag: string;
      ct: string;
    };
    const ctBuf = Buffer.from(inner.ct, "base64");
    ctBuf[0] = ctBuf[0]! ^ 0xff;
    inner.ct = ctBuf.toString("base64");
    parsed.tokens["ssh-1"]!.data = JSON.stringify(inner);
    writeFileSync(vault.vaultPath, JSON.stringify(parsed));

    const tamperedVault = new TokenVault(dir, { safeStorage: null });
    expect(() => tamperedVault.getToken("ssh-1")).toThrow();
    expect(tamperedVault.getTokenSafe("ssh-1")).toBeNull();
  });

  test("rejects decryption if fallback key is rotated", () => {
    const dir = makeTempDir();
    const vault = new TokenVault(dir, { safeStorage: null });
    vault.setToken("remote-2", "another-secret");

    // Rotate .vault.key
    writeFileSync(vault.fallbackKeyPath, "00".repeat(32) + "\n", { mode: 0o600 });
    const rotated = new TokenVault(dir, { safeStorage: null });
    expect(() => rotated.getToken("remote-2")).toThrow();
  });
});
