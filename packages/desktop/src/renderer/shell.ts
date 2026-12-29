import type {
  DesktopRuntimeState,
  DesktopSaveProfileInput,
  DesktopWorkstationProfile,
} from "@cut/shared";

let currentState: DesktopRuntimeState | null = null;
let selectedEditProfileId: string | null = null;

function el<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Missing element #${id}`);
  return node as T;
}

function modeText(mode: DesktopWorkstationProfile["mode"]): string {
  switch (mode) {
    case "local":
      return "本地";
    case "remote":
      return "远程直连";
    case "ssh":
      return "SSH 隧道";
  }
}

function statusMeta(status: DesktopRuntimeState["connectionStatus"]): {
  label: string;
  desc: string;
} {
  switch (status) {
    case "starting":
      return {
        label: "正在启动本机引擎…",
        desc: "正在加载登录 Shell 工具链并在本地随机端口启动 Cut 引擎…",
      };
    case "connecting":
      return {
        label: "正在连接工作站…",
        desc: "正在校验服务健康状态并注入安全会话凭据…",
      };
    case "connected":
      return {
        label: "已连接",
        desc: "工作站已就绪，正在进入 Cut 工作室…",
      };
    case "reconnecting":
      return {
        label: "连接中断，正在自动重连…",
        desc: "正在按指数退避策略尝试恢复连接，你也可以随时切换其他工作站。",
      };
    case "error":
      return {
        label: "连接失败",
        desc: "当前工作站暂不可达。请检查下方错误详情、修改连接参数，或切换回本机引擎。",
      };
    case "stopped":
      return {
        label: "已断开连接",
        desc: "已返回桌面恢复台，请选择一个工作站重新连接。",
      };
  }
}

function renderQuickEdit(profile: DesktopWorkstationProfile): void {
  const box = el<HTMLDivElement>("quick-edit-box");
  const fields = el<HTMLDivElement>("quick-edit-fields");
  const clearBtn = el<HTMLButtonElement>("btn-clear-token");

  if (profile.mode === "local") {
    box.style.display = "none";
    fields.replaceChildren();
    return;
  }

  box.style.display = "block";
  clearBtn.disabled = !profile.hasSavedToken;
  fields.replaceChildren();

  const addField = (
    id: string,
    label: string,
    value: string,
    type = "text",
    full = false,
    placeholder = "",
  ) => {
    const wrap = document.createElement("div");
    wrap.className = full ? "form-field full" : "form-field";
    const lbl = document.createElement("label");
    lbl.className = "form-label";
    lbl.htmlFor = id;
    lbl.textContent = label;
    const input = document.createElement("input");
    input.className = "input";
    input.id = id;
    input.type = type;
    input.value = value;
    if (placeholder) input.placeholder = placeholder;
    wrap.append(lbl, input);
    fields.appendChild(wrap);
  };

  if (profile.mode === "remote") {
    addField(
      "edit-remote-url",
      "远程工作站 URL",
      profile.remoteUrl ?? "",
      "text",
      true,
      "http://192.168.1.50:4310",
    );
  } else {
    const ssh = profile.ssh;
    addField("edit-ssh-host", "SSH 主机", ssh?.host ?? "", "text", false, "workstation.internal");
    addField("edit-ssh-user", "SSH 用户名", ssh?.user ?? "", "text", false, "ubuntu");
    addField("edit-ssh-port", "SSH 端口", String(ssh?.port ?? 22), "number", false);
    addField("edit-ssh-remote-port", "远端 Cut 端口", String(ssh?.remotePort ?? 4310), "number", false);
    addField(
      "edit-ssh-identity",
      "私钥路径 (可选)",
      ssh?.identityFile ?? "",
      "text",
      true,
      "~/.ssh/id_ed25519",
    );
  }

  addField(
    "edit-auth-token",
    profile.hasSavedToken ? "访问令牌 (留空则保留钥匙串中已保存的令牌)" : "访问令牌 (Master Token)",
    "",
    "password",
    true,
    profile.hasSavedToken ? "••••••••••••" : "输入工作站 auth.token",
  );
}

function render(state: DesktopRuntimeState): void {
  currentState = state;
  document.documentElement.dataset.theme = state.theme === "paper" ? "paper" : "dark";

  const titlebarLeft = el<HTMLDivElement>("titlebar-left");
  titlebarLeft.style.paddingLeft =
    state.trafficLightInsetPx > 0 ? `${state.trafficLightInsetPx}px` : "0px";

  const themeBtn = el<HTMLButtonElement>("btn-theme-toggle");
  themeBtn.textContent = state.theme === "paper" ? "切换暗色主题" : "切换暖白纸面";

  // Profile list
  const listEl = el<HTMLDivElement>("profile-list");
  listEl.replaceChildren();
  for (const profile of state.profiles) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `profile-item${profile.id === state.activeProfileId ? " active" : ""}`;

    const top = document.createElement("div");
    top.className = "profile-item-top";
    const nameSpan = document.createElement("span");
    nameSpan.textContent = profile.name;
    const chip = document.createElement("span");
    chip.className = "profile-mode-chip";
    chip.textContent = modeText(profile.mode);
    top.append(nameSpan, chip);

    const sub = document.createElement("div");
    sub.className = "profile-sub";
    if (profile.mode === "local") {
      sub.textContent = "本机独立运行";
    } else if (profile.mode === "remote") {
      sub.textContent = profile.remoteUrl ?? "未配置 URL";
    } else {
      sub.textContent = profile.ssh
        ? `${profile.ssh.user}@${profile.ssh.host}:${profile.ssh.remotePort}`
        : "未配置 SSH";
    }

    btn.append(top, sub);
    btn.addEventListener("click", () => {
      selectedEditProfileId = profile.id;
      void window.cutDesktop?.connectProfile(profile.id);
    });
    listEl.appendChild(btn);
  }

  // Hero & Status
  const badge = el<HTMLDivElement>("status-badge");
  badge.className = `status-badge ${state.connectionStatus}`;
  const meta = statusMeta(state.connectionStatus);
  el<HTMLSpanElement>("status-badge-text").textContent = meta.label;
  el<HTMLHeadingElement>("hero-title").textContent = state.activeProfile.name;
  el<HTMLParagraphElement>("hero-desc").textContent = meta.desc;

  const restartBtn = el<HTMLButtonElement>("btn-restart-local");
  restartBtn.style.display = state.activeProfile.mode === "local" ? "inline-flex" : "none";

  const switchLocalBtn = el<HTMLButtonElement>("btn-switch-local");
  switchLocalBtn.disabled =
    state.activeProfileId === "local-default" &&
    (state.connectionStatus === "starting" || state.connectionStatus === "connected");

  const errBanner = el<HTMLDivElement>("error-banner");
  const errMsg = state.connectionError || state.localEngine.error || state.sshTunnel.error;
  if (errMsg && (state.connectionStatus === "error" || state.connectionStatus === "reconnecting")) {
    errBanner.textContent = errMsg;
    errBanner.classList.add("visible");
  } else {
    errBanner.textContent = "";
    errBanner.classList.remove("visible");
  }

  if (selectedEditProfileId !== state.activeProfile.id) {
    selectedEditProfileId = state.activeProfile.id;
    renderQuickEdit(state.activeProfile);
  } else {
    const clearBtn = document.getElementById("btn-clear-token") as HTMLButtonElement | null;
    if (clearBtn) clearBtn.disabled = !state.activeProfile.hasSavedToken;
  }

  // Binaries & login shell
  el<HTMLSpanElement>("login-shell-badge").textContent = state.localEngine.loginShellLoaded
    ? "登录 Shell 环境已加载"
    : `加密模式: ${state.tokenEncryptionMode === "safestorage" ? "系统钥匙串" : "本地密钥"}`;

  const binGrid = el<HTMLDivElement>("binaries-grid");
  binGrid.replaceChildren();
  const entries = Object.entries(state.localEngine.resolvedBinaries ?? {});
  if (entries.length === 0) {
    const chip = document.createElement("span");
    chip.className = "bin-chip";
    chip.textContent = "等待本机工具链检测…";
    binGrid.appendChild(chip);
  } else {
    for (const [name, binPath] of entries) {
      const chip = document.createElement("span");
      chip.className = `bin-chip${binPath ? " ok" : ""}`;
      chip.title = binPath ?? "未检测到";
      chip.textContent = `${name}: ${binPath ? "已就绪" : "未找到"}`;
      binGrid.appendChild(chip);
    }
  }

  // Engine logs
  const metaParts: string[] = [];
  if (state.localEngine.pid) metaParts.push(`PID ${state.localEngine.pid}`);
  if (state.localEngine.port) metaParts.push(`端口 ${state.localEngine.port}`);
  if (state.localEngine.restartCount > 0) metaParts.push(`已重启 ${state.localEngine.restartCount} 次`);
  el<HTMLSpanElement>("engine-meta").textContent = metaParts.join(" · ");

  const logEl = el<HTMLPreElement>("log-tail");
  logEl.textContent =
    state.localEngine.lastLogTail.length > 0
      ? state.localEngine.lastLogTail.join("\n")
      : "暂无本机引擎日志输出。";
  logEl.scrollTop = logEl.scrollHeight;
}

function readQuickEditPayload(profile: DesktopWorkstationProfile): DesktopSaveProfileInput {
  const tokenInput = document.getElementById("edit-auth-token") as HTMLInputElement | null;
  const authToken = tokenInput && tokenInput.value.trim() ? tokenInput.value.trim() : undefined;

  if (profile.mode === "remote") {
    const urlInput = document.getElementById("edit-remote-url") as HTMLInputElement | null;
    return {
      id: profile.id,
      name: profile.name,
      mode: "remote",
      remoteUrl: urlInput?.value.trim() ?? profile.remoteUrl,
      ...(authToken !== undefined ? { authToken } : {}),
      autoDownloadRenders: profile.autoDownloadRenders,
      rendersDownloadDir: profile.rendersDownloadDir,
    };
  }

  const hostInput = document.getElementById("edit-ssh-host") as HTMLInputElement | null;
  const userInput = document.getElementById("edit-ssh-user") as HTMLInputElement | null;
  const portInput = document.getElementById("edit-ssh-port") as HTMLInputElement | null;
  const remotePortInput = document.getElementById("edit-ssh-remote-port") as HTMLInputElement | null;
  const identityInput = document.getElementById("edit-ssh-identity") as HTMLInputElement | null;

  return {
    id: profile.id,
    name: profile.name,
    mode: "ssh",
    ssh: {
      host: hostInput?.value.trim() ?? profile.ssh?.host ?? "",
      user: userInput?.value.trim() ?? profile.ssh?.user ?? "",
      port: Number(portInput?.value || profile.ssh?.port || 22),
      remoteHost: profile.ssh?.remoteHost ?? "127.0.0.1",
      remotePort: Number(remotePortInput?.value || profile.ssh?.remotePort || 4310),
      ...(identityInput?.value.trim() ? { identityFile: identityInput.value.trim() } : {}),
    },
    ...(authToken !== undefined ? { authToken } : {}),
    autoDownloadRenders: profile.autoDownloadRenders,
    rendersDownloadDir: profile.rendersDownloadDir,
  };
}

async function init(): Promise<void> {
  const desktop = window.cutDesktop;
  if (!desktop) return;

  el<HTMLDivElement>("titlebar").addEventListener("dblclick", (e) => {
    const target = e.target as HTMLElement;
    if (target.closest("button, input, select, a")) return;
    void desktop.windowAction("doubleClickTitlebar");
  });

  el<HTMLButtonElement>("btn-theme-toggle").addEventListener("click", () => {
    if (!currentState) return;
    const nextTheme = currentState.theme === "paper" ? "dark" : "paper";
    void desktop.syncThemeAndLocale({ theme: nextTheme, locale: currentState.locale });
  });

  el<HTMLButtonElement>("btn-switch-local").addEventListener("click", () => {
    void desktop.connectProfile("local-default");
  });

  el<HTMLButtonElement>("btn-reconnect").addEventListener("click", () => {
    if (!currentState) return;
    void desktop.connectProfile(currentState.activeProfileId);
  });

  el<HTMLButtonElement>("btn-restart-local").addEventListener("click", () => {
    void desktop.restartLocalEngine();
  });

  el<HTMLButtonElement>("btn-save-connect").addEventListener("click", async () => {
    if (!currentState) return;
    const feedback = el<HTMLSpanElement>("probe-feedback");
    try {
      const payload = readQuickEditPayload(currentState.activeProfile);
      await desktop.saveProfile(payload);
      feedback.textContent = "已保存，正在重连…";
      await desktop.connectProfile(currentState.activeProfile.id);
    } catch (err) {
      feedback.textContent = err instanceof Error ? err.message : String(err);
    }
  });

  el<HTMLButtonElement>("btn-probe-conn").addEventListener("click", async () => {
    if (!currentState) return;
    const feedback = el<HTMLSpanElement>("probe-feedback");
    feedback.textContent = "正在探测…";
    try {
      const payload = readQuickEditPayload(currentState.activeProfile);
      const res = await desktop.probeProfile({
        mode: payload.mode,
        remoteUrl: payload.remoteUrl,
        ssh: payload.ssh,
        profileId: currentState.activeProfile.id,
        authToken: payload.authToken,
      });
      if (res.ok) {
        feedback.textContent = `连通正常 (${res.latencyMs}ms${res.authenticated ? " · 已鉴权" : " · 需登录"})`;
      } else {
        feedback.textContent = `探测失败: ${res.error ?? "不可达"}`;
      }
    } catch (err) {
      feedback.textContent = err instanceof Error ? err.message : String(err);
    }
  });

  el<HTMLButtonElement>("btn-clear-token").addEventListener("click", async () => {
    if (!currentState) return;
    const feedback = el<HTMLSpanElement>("probe-feedback");
    const p = currentState.activeProfile;
    await desktop.saveProfile({
      id: p.id,
      name: p.name,
      mode: p.mode,
      remoteUrl: p.remoteUrl,
      ssh: p.ssh,
      authToken: "",
      autoDownloadRenders: p.autoDownloadRenders,
      rendersDownloadDir: p.rendersDownloadDir,
    });
    feedback.textContent = "已清除存储的访问令牌";
  });

  desktop.onStateChange((state) => {
    render(state);
  });

  const initialState = await desktop.getState();
  render(initialState);
}

void init();
