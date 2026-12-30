import type { AuthStatusResponse } from "@cut/shared";
import { create } from "zustand";
import { api, ApiError, setUnauthorizedHandler } from "../lib/api";
import { getDesktopBridge, useDesktopStore } from "../lib/desktopBridge";
import { getLocale, L, localizeServerError } from "../lib/i18n";

const attemptedAutoAuthOrigins = new Set<string>();

function resolveCurrentOriginKey(): string {
  const runtimeOrigin = useDesktopStore.getState().state?.activeOrigin;
  if (runtimeOrigin) return runtimeOrigin;
  if (typeof window !== "undefined") return window.location.origin;
  return "default";
}

interface AuthState {
  status: AuthStatusResponse | null;
  initialized: boolean;
  checking: boolean;
  submitting: boolean;
  error: string | null;

  checkAuth: () => Promise<void>;
  login: (token: string) => Promise<boolean>;
  logout: () => Promise<void>;
  /** A request was refused for lack of a login: confirm it and return to the login screen. */
  handleUnauthorized: () => Promise<void>;
  clearError: () => void;
}

let recheckingSession = false;

export const useAuthStore = create<AuthState>((set, get) => ({
  status: null,
  initialized: false,
  checking: true,
  submitting: false,
  error: null,

  checkAuth: async () => {
    set({ checking: true, error: null });
    try {
      let status = await api.getAuthStatus();
      let autoAuthError: string | null = null;

      if (!status.authenticated) {
        const desktop = getDesktopBridge();
        if (desktop) {
          const originKey = resolveCurrentOriginKey();
          if (!attemptedAutoAuthOrigins.has(originKey)) {
            attemptedAutoAuthOrigins.add(originKey);
            try {
              const savedToken = await desktop.getActiveSessionToken();
              if (savedToken && savedToken.trim()) {
                const loginRes = await api.login(savedToken.trim());
                if (loginRes.ok) {
                  status = await api.getAuthStatus();
                } else {
                  const loc = getLocale();
                  autoAuthError = loginRes.error
                    ? localizeServerError(loginRes.error, loc)
                    : L(loc, "自动登录令牌无效，请重新输入或在工作站中心更新", "Saved token rejected; enter token or update in Workstation Center");
                }
              }
            } catch (loginErr) {
              const loc = getLocale();
              const raw =
                loginErr instanceof ApiError
                  ? loginErr.message
                  : loginErr instanceof Error
                    ? loginErr.message
                    : "";
              autoAuthError = raw
                ? localizeServerError(raw, loc)
                : L(loc, "自动登录失败，请重新验证访问令牌", "Auto-login failed; verify access token");
            }
          }
        }
      }

      set({ status, initialized: true, checking: false, error: autoAuthError });
    } catch (err) {
      const loc = getLocale();
      set({
        initialized: true,
        checking: false,
        error:
          err instanceof Error
            ? localizeServerError(err.message, loc)
            : L(loc, "无法连接到 Cut 服务，请确认服务已启动", "Failed to reach Cut server"),
      });
    }
  },

  login: async (token: string) => {
    set({ submitting: true, error: null });
    try {
      const res = await api.login(token.trim());
      if (!res.ok) {
        const loc = getLocale();
        set({
          submitting: false,
          error: res.error
            ? localizeServerError(res.error, loc)
            : L(loc, "身份验证失败", "Authentication failed"),
        });
        return false;
      }
      const status = await api.getAuthStatus();
      set({ status, submitting: false, error: null });
      return status.authenticated;
    } catch (err) {
      const loc = getLocale();
      const raw =
        err instanceof ApiError
          ? err.message
          : err instanceof Error
            ? err.message
            : "";
      const msg = raw
        ? localizeServerError(raw, loc)
        : L(loc, "登录失败，请稍后重试", "Login failed");
      set({ submitting: false, error: msg });
      return false;
    }
  },

  logout: async () => {
    let error: string | null = null;
    try {
      await api.logout();
    } catch {
      error = L(
        getLocale(),
        "退出请求未送达服务器，登录状态可能仍有效",
        "The sign-out request did not reach the server; this session may still be active",
      );
    }
    set((s) => ({
      status: s.status ? { ...s.status, authenticated: false } : null,
      error,
    }));
  },

  handleUnauthorized: async () => {
    if (recheckingSession || !get().status?.authenticated) return;
    recheckingSession = true;
    try {
      const status = await api.getAuthStatus();
      if (status.authenticated) return;
      // Let the desktop app sign in again with its saved token before asking the user
      attemptedAutoAuthOrigins.delete(resolveCurrentOriginKey());
      await get().checkAuth();
      if (!get().status?.authenticated && !get().error) {
        set({
          error: L(getLocale(), "登录已过期，请重新登录", "Your session has expired. Please sign in again."),
        });
      }
    } catch {
      // Server unreachable: keep the current screen, the next request checks again
    } finally {
      recheckingSession = false;
    }
  },

  clearError: () => set({ error: null }),
}));

setUnauthorizedHandler(() => void useAuthStore.getState().handleUnauthorized());
