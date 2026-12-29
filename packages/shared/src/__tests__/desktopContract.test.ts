import { describe, expect, it } from "bun:test";
import {
  computeTrafficLightInsetPx,
  createDefaultLocalProfile,
  DEFAULT_LOCAL_PROFILE_ID,
  DEFAULT_REMOTE_CUT_PORT,
  DEFAULT_REMOTE_HOST,
  DEFAULT_SSH_PORT,
  normalizeRemoteUrl,
  TRAFFIC_LIGHT_INSET_PX,
  validateSshConfig,
} from "../index.js";

describe("shared desktop contract helpers", () => {
  it("creates the built-in default local workstation profile", () => {
    const profile = createDefaultLocalProfile();
    expect(profile).toEqual({
      id: DEFAULT_LOCAL_PROFILE_ID,
      name: "本机引擎 (Mac)",
      mode: "local",
      preferredLocalPort: 0,
      hasSavedToken: false,
      autoDownloadRenders: true,
      builtin: true,
    });
  });

  it("computes macOS traffic-light inset only when windowed on darwin", () => {
    expect(computeTrafficLightInsetPx("darwin", false)).toBe(TRAFFIC_LIGHT_INSET_PX);
    expect(computeTrafficLightInsetPx("darwin", true)).toBe(0);
    expect(computeTrafficLightInsetPx("linux", false)).toBe(0);
    expect(computeTrafficLightInsetPx("win32", false)).toBe(0);
  });
});

describe("validateSshConfig", () => {
  it("fills sensible defaults for minimal valid SSH configs", () => {
    const res = validateSshConfig({
      host: " workstation.internal ",
      user: " cutuser ",
    });
    expect(res).toEqual({
      ok: true,
      config: {
        host: "workstation.internal",
        user: "cutuser",
        port: DEFAULT_SSH_PORT,
        remoteHost: DEFAULT_REMOTE_HOST,
        remotePort: DEFAULT_REMOTE_CUT_PORT,
      },
    });
  });

  it("preserves valid custom ports, identityFile with spaces, and safe extraArgs", () => {
    const res = validateSshConfig({
      host: "10.0.0.42",
      port: 2222,
      user: "studio",
      remoteHost: "127.0.0.1",
      remotePort: 20106,
      identityFile: "/Users/alice/My Keys/id_ed25519",
      extraArgs: ["-o", "StrictHostKeyChecking=accept-new", "-C"],
    });
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.config.port).toBe(2222);
      expect(res.config.remotePort).toBe(20106);
      expect(res.config.identityFile).toBe("/Users/alice/My Keys/id_ed25519");
      expect(res.config.extraArgs).toEqual(["-o", "StrictHostKeyChecking=accept-new", "-C"]);
    }
  });

  it("rejects option-like or whitespace-containing host, user, and remoteHost", () => {
    expect(validateSshConfig({ host: "-oProxyCommand=id", user: "alice" }).ok).toBe(false);
    expect(validateSshConfig({ host: "host one", user: "alice" }).ok).toBe(false);
    expect(validateSshConfig({ host: "victim@evil.com", user: "alice" }).ok).toBe(false);
    expect(validateSshConfig({ host: "example.com", user: "-alice" }).ok).toBe(false);
    expect(validateSshConfig({ host: "example.com", user: "alice@bad" }).ok).toBe(false);
    expect(validateSshConfig({ host: "example.com", user: "alice", remoteHost: "-bad" }).ok).toBe(false);
    expect(validateSshConfig({ host: "example.com", user: "alice", remoteHost: "127.0.0.1;id" }).ok).toBe(false);
    expect(validateSshConfig({ host: "example.com", user: "alice", remoteHost: "127.0.0.1:22:evil.com" }).ok).toBe(false);
    expect(validateSshConfig({ host: "example.com", user: "alice", remoteHost: "::1" }).ok).toBe(false);
    expect(validateSshConfig({ host: "example.com", user: "alice", remoteHost: "[::1]" }).ok).toBe(true);
  });

  it("rejects out-of-range or non-integer ports", () => {
    expect(validateSshConfig({ host: "h", user: "u", port: 0 }).ok).toBe(false);
    expect(validateSshConfig({ host: "h", user: "u", port: 65536 }).ok).toBe(false);
    expect(validateSshConfig({ host: "h", user: "u", port: 22.5 }).ok).toBe(false);
    expect(validateSshConfig({ host: "h", user: "u", remotePort: 0 }).ok).toBe(false);
    expect(validateSshConfig({ host: "h", user: "u", remotePort: 70000 }).ok).toBe(false);
  });

  it("rejects ProxyCommand, LocalCommand, config-file, provider, dangling flags, and shell metacharacter injection", () => {
    expect(
      validateSshConfig({
        host: "h",
        user: "u",
        identityFile: "-oProxyCommand=whoami",
      }).ok,
    ).toBe(false);

    const badArgLists: string[][] = [
      ["-o", "ProxyCommand=nc 127.0.0.1 1234"],
      ["-oProxyCommand=id"],
      ["-o", "LocalCommand=touch /tmp/pwn"],
      ["-oLocalCommand=id"],
      ["-o", "RemoteCommand=sh"],
      ["-o", "PermitLocalCommand=yes"],
      ["-o", "KnownHostsCommand=/tmp/x"],
      ["-F", "/tmp/evil_ssh_config"],
      ["-F/tmp/evil_ssh_config"],
      ["--config", "/tmp/evil_ssh_config"],
      ["-o", "Include=/tmp/evil_ssh_config"],
      ["-oInclude=/tmp/evil_ssh_config"],
      ["-o", "PKCS11Provider=/tmp/evil.so"],
      ["-oPKCS11Provider=/tmp/evil.so"],
      ["-o", "SecurityKeyProvider=/tmp/evil.so"],
      ["-oSecurityKeyProvider=/tmp/evil.so"],
      ["-o"],
      ["-i"],
      ["-F"],
      ["-p"],
      ["-l"],
      ["-J"],
      ["-L"],
      ["-R"],
      ["-D"],
      ["-W"],
      ["-c"],
      ["-E"],
      ["-S"],
      ["-b"],
      ["-o", "-L"],
      ["-J", "bastion;rm -rf /"],
      ["-o", "User=$(whoami)"],
      ["-o", "Hostname=a`id`"],
      ["-o", "SendEnv=FOO\nProxyCommand=id"],
    ];

    for (const extraArgs of badArgLists) {
      const res = validateSshConfig({ host: "h", user: "u", extraArgs });
      expect(res.ok).toBe(false);
    }
  });
});

describe("normalizeRemoteUrl", () => {
  it("normalizes http and https URLs and strips trailing slashes, query, and hash", () => {
    expect(normalizeRemoteUrl("http://192.168.1.50:20106/")).toEqual({
      ok: true,
      url: "http://192.168.1.50:20106",
      origin: "http://192.168.1.50:20106",
    });
    expect(normalizeRemoteUrl("https://cut.studio.internal/workspace/?a=1#frag")).toEqual({
      ok: true,
      url: "https://cut.studio.internal/workspace",
      origin: "https://cut.studio.internal",
    });
  });

  it("defaults scheme to http:// for bare host:port and IPv6 addresses", () => {
    expect(normalizeRemoteUrl("localhost:20106")).toEqual({
      ok: true,
      url: "http://localhost:20106",
      origin: "http://localhost:20106",
    });
    expect(normalizeRemoteUrl("10.0.0.5:4310")).toEqual({
      ok: true,
      url: "http://10.0.0.5:4310",
      origin: "http://10.0.0.5:4310",
    });
    expect(normalizeRemoteUrl("gpu-box:20106")).toEqual({
      ok: true,
      url: "http://gpu-box:20106",
      origin: "http://gpu-box:20106",
    });
    expect(normalizeRemoteUrl("[::1]:20106")).toEqual({
      ok: true,
      url: "http://[::1]:20106",
      origin: "http://[::1]:20106",
    });
  });

  it("rejects empty strings, whitespace, non-http(s) schemes, and embedded credentials", () => {
    expect(normalizeRemoteUrl("").ok).toBe(false);
    expect(normalizeRemoteUrl("   ").ok).toBe(false);
    expect(normalizeRemoteUrl("http://bad host:4310").ok).toBe(false);
    expect(normalizeRemoteUrl("ftp://192.168.1.50:21").ok).toBe(false);
    expect(normalizeRemoteUrl("javascript:alert(1)").ok).toBe(false);
    expect(normalizeRemoteUrl("javascript:123").ok).toBe(false);
    expect(normalizeRemoteUrl("data:text/html,hi").ok).toBe(false);
    expect(normalizeRemoteUrl("file:///etc/passwd").ok).toBe(false);
    expect(normalizeRemoteUrl("http://user:secret@192.168.1.50:4310").ok).toBe(false);
  });
});
