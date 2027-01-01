import { createRequire } from "node:module";
import { deflateSync } from "node:zlib";
import type {
  DesktopConnectionStatus,
  DesktopLocale,
  DesktopNavigationCommand,
  DesktopRuntimeState,
} from "@cut/shared";

function loadElectronModule(): typeof import("electron") {
  const req = typeof require === "function" ? require : createRequire(process.cwd() + "/package.json");
  return req("electron") as typeof import("electron");
}

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i]!;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const typeBuf = Buffer.from(type, "ascii");
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function createMonochromeTrayPng16(): Buffer {
  const width = 16;
  const height = 16;
  // Clean 16x16 geometric frame/play-cut glyph (white pixels with alpha for template image)
  const glyph = [
    "................",
    "..############..",
    ".#............#.",
    ".#..##........#.",
    ".#..####......#.",
    ".#..######....#.",
    ".#..########..#.",
    ".#..########..#.",
    ".#..######....#.",
    ".#..####......#.",
    ".#..##........#.",
    ".#............#.",
    "..############..",
    "................",
    "................",
    "................",
  ];

  const rows: Buffer[] = [];
  for (let y = 0; y < height; y++) {
    const row = Buffer.alloc(1 + width * 4);
    row[0] = 0; // filter none
    const line = glyph[y] ?? "................";
    for (let x = 0; x < width; x++) {
      const on = line[x] === "#";
      const offset = 1 + x * 4;
      row[offset] = 255;
      row[offset + 1] = 255;
      row[offset + 2] = 255;
      row[offset + 3] = on ? 235 : 0;
    }
    rows.push(row);
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const compressed = deflateSync(Buffer.concat(rows));
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

  return Buffer.concat([
    signature,
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", compressed),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

function statusLabel(status: DesktopConnectionStatus, locale: DesktopLocale): string {
  if (locale === "en") {
    switch (status) {
      case "connected":
        return "Connected";
      case "connecting":
        return "Connecting";
      case "starting":
        return "Starting";
      case "reconnecting":
        return "Reconnecting";
      case "error":
        return "Error";
      case "stopped":
        return "Stopped";
    }
  }
  switch (status) {
    case "connected":
      return "已连接";
    case "connecting":
      return "连接中";
    case "starting":
      return "启动中";
    case "reconnecting":
      return "重连中";
    case "error":
      return "连接异常";
    case "stopped":
      return "已停止";
  }
}

export interface MenuTrayCallbacks {
  showMainWindow: () => void;
  sendNavigationCommand: (cmd: DesktopNavigationCommand) => void;
  connectProfile: (profileId: string) => Promise<unknown>;
  restartLocalEngine: () => Promise<unknown>;
  openDownloadsDir: () => Promise<string>;
  openLogsDir: () => void;
  quitApp: () => void;
}

/** Everything of the state that `rebuildMenus` shows. */
export function menuKey(state: DesktopRuntimeState): string {
  return JSON.stringify([
    state.locale,
    state.connectionStatus,
    state.activeProfileId,
    state.activeProfile.name,
    state.profiles,
  ]);
}

export class MenuTrayController {
  private tray: Electron.Tray | null = null;
  private lastState: DesktopRuntimeState | null = null;
  private lastMenuKey = "";

  constructor(private readonly callbacks: MenuTrayCallbacks) {}

  private getElectron(): typeof import("electron") {
    return loadElectronModule();
  }

  init(): void {
    this.createTray();
    this.rebuildMenus();
  }

  update(state: DesktopRuntimeState): void {
    this.lastState = state;
    // State arrives with every log line and download step; replacing the whole menu bar each time
    // is slow and closes a menu the user has open, so only do it when the menus would differ.
    if (menuKey(state) !== this.lastMenuKey) this.rebuildMenus();
  }

  destroy(): void {
    if (this.tray && !this.tray.isDestroyed()) {
      this.tray.destroy();
    }
    this.tray = null;
  }

  private isHeadlessLinux(): boolean {
    return (
      process.platform === "linux" &&
      (process.env.CUT_DESKTOP_HEADLESS === "1" ||
        (!process.env.DISPLAY && !process.env.WAYLAND_DISPLAY))
    );
  }

  private createTray(): void {
    if (this.tray && !this.tray.isDestroyed()) return;
    if (this.isHeadlessLinux()) {
      this.tray = null;
      return;
    }
    try {
      const { Tray, nativeImage } = this.getElectron();
      const png = createMonochromeTrayPng16();
      const img = nativeImage.createFromBuffer(png);
      if (process.platform === "darwin") {
        img.setTemplateImage(true);
      }
      this.tray = new Tray(img);
      this.tray.setToolTip("Cut");
      this.tray.on("click", () => {
        this.callbacks.showMainWindow();
      });
    } catch {
      // Headless or unsupported tray environment — ignore cleanly
      this.tray = null;
    }
  }

  rebuildMenus(): void {
    const state = this.lastState;
    this.lastMenuKey = state ? menuKey(state) : "";
    const locale: DesktopLocale = state?.locale ?? "zh-CN";
    const en = locale === "en";

    try {
      const { app, Menu } = this.getElectron();
      const template: Electron.MenuItemConstructorOptions[] = [];

      if (process.platform === "darwin") {
        template.push({
          label: app.name || "Cut",
          submenu: [
            { role: "about", label: en ? "About Cut" : "关于 Cut" },
            { type: "separator" },
            {
              label: en ? "Workstation Center…" : "工作站连接中心…",
              accelerator: "CmdOrCtrl+,",
              click: () =>
                this.callbacks.sendNavigationCommand({ action: "open_workstation_center" }),
            },
            {
              label: en ? "Settings…" : "偏好与环境设置…",
              click: () => this.callbacks.sendNavigationCommand({ action: "open_settings" }),
            },
            { type: "separator" },
            { role: "services", label: en ? "Services" : "服务" },
            { type: "separator" },
            { role: "hide", label: en ? "Hide Cut" : "隐藏 Cut" },
            { role: "hideOthers", label: en ? "Hide Others" : "隐藏其他" },
            { role: "unhide", label: en ? "Show All" : "全部显示" },
            { type: "separator" },
            {
              label: en ? "Quit Cut" : "退出 Cut",
              accelerator: "CmdOrCtrl+Q",
              click: () => this.callbacks.quitApp(),
            },
          ],
        });
      }

      template.push({
        label: en ? "File" : "文件",
        submenu: [
          {
            label: en ? "New Project" : "新建视频项目",
            accelerator: "CmdOrCtrl+N",
            click: () => this.callbacks.sendNavigationCommand({ action: "new_project" }),
          },
          {
            label: en ? "Open Exports Folder" : "打开导出文件夹",
            accelerator: "CmdOrCtrl+Shift+O",
            click: () => {
              void this.callbacks.openDownloadsDir();
            },
          },
          { type: "separator" },
          process.platform === "darwin"
            ? { role: "close", label: en ? "Close Window" : "关闭窗口" }
            : {
                label: en ? "Quit" : "退出",
                accelerator: "CmdOrCtrl+Q",
                click: () => this.callbacks.quitApp(),
              },
        ],
      });

      template.push({
        label: en ? "Edit" : "编辑",
        submenu: [
          { role: "undo", label: en ? "Undo" : "撤销" },
          { role: "redo", label: en ? "Redo" : "重做" },
          { type: "separator" },
          { role: "cut", label: en ? "Cut" : "剪切" },
          { role: "copy", label: en ? "Copy" : "复制" },
          { role: "paste", label: en ? "Paste" : "粘贴" },
          { role: "selectAll", label: en ? "Select All" : "全选" },
        ],
      });

      template.push({
        label: en ? "View" : "视图",
        submenu: [
          {
            label: en ? "Toggle Cut Producer" : "切换 Cut Producer 助手",
            accelerator: "CmdOrCtrl+.",
            click: () => this.callbacks.sendNavigationCommand({ action: "toggle_app_producer" }),
          },
          {
            label: en ? "Global Asset Library" : "全局媒体素材库",
            accelerator: "CmdOrCtrl+Shift+L",
            click: () => this.callbacks.sendNavigationCommand({ action: "open_global_library" }),
          },
          {
            label: en ? "Brand Kit Studio" : "品牌套件库",
            accelerator: "CmdOrCtrl+Shift+B",
            click: () => this.callbacks.sendNavigationCommand({ action: "open_brand_studio" }),
          },
          { type: "separator" },
          { role: "reload", label: en ? "Reload" : "重新加载" },
          { role: "toggleDevTools", label: en ? "Developer Tools" : "开发者工具" },
          { type: "separator" },
          { role: "togglefullscreen", label: en ? "Toggle Full Screen" : "进入/退出全屏" },
        ],
      });

      const profileItems: Electron.MenuItemConstructorOptions[] = (state?.profiles ?? []).map(
        (profile) => ({
          label: `${profile.name}${profile.id === state?.activeProfileId ? (en ? " (Active)" : " (当前)") : ""}`,
          type: "radio",
          checked: profile.id === state?.activeProfileId,
          click: () => {
            void this.callbacks.connectProfile(profile.id);
          },
        }),
      );

      template.push({
        label: en ? "Workstation" : "工作站",
        submenu: [
          {
            label: en ? "Workstation Connection Center…" : "工作站连接中心…",
            accelerator: "CmdOrCtrl+Shift+W",
            click: () =>
              this.callbacks.sendNavigationCommand({ action: "open_workstation_center" }),
          },
          {
            label: en ? "Restart Local Engine" : "重启本地引擎",
            click: () => {
              void this.callbacks.restartLocalEngine();
            },
          },
          ...(profileItems.length > 0
            ? [{ type: "separator" } as const, ...profileItems]
            : []),
        ],
      });

      template.push({
        label: en ? "Window" : "窗口",
        submenu: [
          { role: "minimize", label: en ? "Minimize" : "最小化" },
          { role: "zoom", label: en ? "Zoom" : "缩放" },
          ...(process.platform === "darwin"
            ? [
                { type: "separator" } as const,
                { role: "front", label: en ? "Bring All to Front" : "前置全部窗口" } as const,
              ]
            : []),
        ],
      });

      template.push({
        label: en ? "Help" : "帮助",
        submenu: [
          {
            label: en ? "Open Workstation Diagnostics" : "打开工作站诊断信息",
            click: () =>
              this.callbacks.sendNavigationCommand({ action: "open_workstation_center" }),
          },
          {
            label: en ? "Open Logs Folder" : "打开日志文件夹",
            click: () => this.callbacks.openLogsDir(),
          },
        ],
      });

      Menu.setApplicationMenu(Menu.buildFromTemplate(template));

      if (this.tray && !this.tray.isDestroyed()) {
        const profileName = state?.activeProfile.name ?? (en ? "Local Engine" : "本机引擎");
        const stText = state ? statusLabel(state.connectionStatus, locale) : en ? "Starting" : "启动中";
        this.tray.setToolTip(`Cut — ${profileName} (${stText})`);

        const trayMenu = Menu.buildFromTemplate([
          {
            label: `${profileName} · ${stText}`,
            enabled: false,
          },
          { type: "separator" },
          {
            label: en ? "Show Main Window" : "显示主窗口",
            click: () => this.callbacks.showMainWindow(),
          },
          {
            label: en ? "Workstation Center…" : "工作站连接中心…",
            click: () =>
              this.callbacks.sendNavigationCommand({ action: "open_workstation_center" }),
          },
          {
            label: en ? "Open Exports Folder" : "打开导出文件夹",
            click: () => {
              void this.callbacks.openDownloadsDir();
            },
          },
          ...(profileItems.length > 0
            ? [
                { type: "separator" } as const,
                {
                  label: en ? "Switch Workstation" : "切换工作站",
                  submenu: profileItems,
                } as const,
              ]
            : []),
          { type: "separator" },
          {
            label: en ? "Quit Cut" : "退出 Cut",
            click: () => this.callbacks.quitApp(),
          },
        ]);
        this.tray.setContextMenu(trayMenu);
      }
    } catch {
      // ignore if outside Electron app lifecycle
    }
  }
}
