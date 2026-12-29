import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_LOCAL_PROFILE_ID } from "@cut/shared";
import { ProfileStore } from "../main/profileStore.js";
import { TokenVault } from "../main/tokenVault.js";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "cut-desktop-prof-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("ProfileStore", () => {
  test("initializes default local-default profile and persists atomically", () => {
    const dir = makeTempDir();
    const store = new ProfileStore(dir);

    const profiles = store.listProfiles();
    expect(profiles.length).toBe(1);
    expect(profiles[0]?.id).toBe(DEFAULT_LOCAL_PROFILE_ID);
    expect(profiles[0]?.name).toBe("本机引擎 (Mac)");
    expect(profiles[0]?.mode).toBe("local");
    expect(profiles[0]?.autoDownloadRenders).toBe(true);
    expect(profiles[0]?.builtin).toBe(true);
    expect(existsSync(join(dir, "workstations.json"))).toBe(true);
  });

  test("forbids deleting built-in local profile", () => {
    const dir = makeTempDir();
    const store = new ProfileStore(dir);
    expect(() => store.deleteProfile(DEFAULT_LOCAL_PROFILE_ID)).toThrow();
  });

  test("validates remote URLs and SSH configs against injection", () => {
    const dir = makeTempDir();
    const store = new ProfileStore(dir);

    expect(() =>
      store.saveProfile({
        name: "Bad Creds",
        mode: "remote",
        remoteUrl: "http://user:pass@192.168.1.10:4310",
      }),
    ).toThrow();

    expect(() =>
      store.saveProfile({
        name: "Bad Scheme",
        mode: "remote",
        remoteUrl: "ftp://192.168.1.10:4310",
      }),
    ).toThrow();

    expect(() =>
      store.saveProfile({
        name: "SSH Injection",
        mode: "ssh",
        ssh: {
          host: "example.com",
          port: 22,
          user: "ubuntu",
          remotePort: 4310,
          extraArgs: ["-oProxyCommand=rm -rf /"],
        },
      }),
    ).toThrow();

    expect(() =>
      store.saveProfile({
        name: "SSH Leading Dash",
        mode: "ssh",
        ssh: {
          host: "-oPermitLocalCommand=yes",
          port: 22,
          user: "ubuntu",
          remotePort: 4310,
        },
      }),
    ).toThrow();
  });

  test("CRUD operations sync encrypted tokens cleanly without plaintext leaks", () => {
    const dir = makeTempDir();
    const vault = new TokenVault(dir, { safeStorage: null });
    const store = new ProfileStore(dir, vault);

    const created = store.saveProfile({
      name: "Linux Render Node",
      mode: "remote",
      remoteUrl: "192.168.1.50:4310/",
      authToken: "super-secret-master-token",
      autoDownloadRenders: true,
    });

    expect(created.remoteUrl).toBe("http://192.168.1.50:4310");
    expect(created.hasSavedToken).toBe(true);
    expect(vault.getToken(created.id)).toBe("super-secret-master-token");

    // Ensure workstations.json never contains the plaintext token
    const rawWorkstations = readFileSync(join(dir, "workstations.json"), "utf8");
    expect(rawWorkstations).not.toContain("super-secret-master-token");

    // Updating without authToken preserves existing token
    const renamed = store.saveProfile({
      id: created.id,
      name: "Linux Studio 01",
      mode: "remote",
      remoteUrl: "https://cut.internal:8443",
    });
    expect(renamed.name).toBe("Linux Studio 01");
    expect(renamed.hasSavedToken).toBe(true);
    expect(vault.getToken(created.id)).toBe("super-secret-master-token");

    // Clearing token with ""
    const cleared = store.saveProfile({
      id: created.id,
      name: "Linux Studio 01",
      mode: "remote",
      remoteUrl: "https://cut.internal:8443",
      authToken: "",
    });
    expect(cleared.hasSavedToken).toBe(false);
    expect(vault.getToken(created.id)).toBeNull();

    // Reload from disk
    const reloaded = new ProfileStore(dir, vault);
    expect(reloaded.getProfile(created.id)?.name).toBe("Linux Studio 01");

    // Delete resets active profile back to local-default
    reloaded.setActiveProfile(created.id);
    expect(reloaded.deleteProfile(created.id)).toBe(true);
    expect(reloaded.getActiveProfileId()).toBe(DEFAULT_LOCAL_PROFILE_ID);
  });

  test("recovers gracefully from corrupt workstations.json", () => {
    const dir = makeTempDir();
    writeFileSync(join(dir, "workstations.json"), "{ not-valid-json");
    const store = new ProfileStore(dir);
    expect(store.listProfiles().length).toBe(1);
    expect(store.getActiveProfileId()).toBe(DEFAULT_LOCAL_PROFILE_ID);
  });
});
