import type { AuthStatusResponse } from "@cut/shared";
import { create } from "zustand";
import { api, ApiError } from "../lib/api";
import { getLocale, L, localizeServerError } from "../lib/i18n";

interface AuthState {
  status: AuthStatusResponse | null;
  initialized: boolean;
  checking: boolean;
  submitting: boolean;
  error: string | null;

  checkAuth: () => Promise<void>;
  login: (token: string) => Promise<boolean>;
  logout: () => Promise<void>;
  clearError: () => void;
}

export const useAuthStore = create<AuthState>((set) => ({
  status: null,
  initialized: false,
  checking: true,
  submitting: false,
  error: null,

  checkAuth: async () => {
    set({ checking: true, error: null });
    try {
      const status = await api.getAuthStatus();
      set({ status, initialized: true, checking: false });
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
    try {
      await api.logout();
    } finally {
      set((s) => ({
        status: s.status ? { ...s.status, authenticated: false } : null,
        error: null,
      }));
    }
  },

  clearError: () => set({ error: null }),
}));
