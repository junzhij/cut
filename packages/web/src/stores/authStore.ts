import type { AuthStatusResponse } from "@cut/shared";
import { create } from "zustand";
import { api, ApiError } from "../lib/api";

interface AuthState {
  status: AuthStatusResponse | null;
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
  checking: true,
  submitting: false,
  error: null,

  checkAuth: async () => {
    set({ checking: true, error: null });
    try {
      const status = await api.getAuthStatus();
      set({ status, checking: false });
    } catch (err) {
      set({
        checking: false,
        error: err instanceof Error ? err.message : "Failed to reach Cut server",
      });
    }
  },

  login: async (token: string) => {
    set({ submitting: true, error: null });
    try {
      const res = await api.login(token.trim());
      if (!res.ok) {
        set({ submitting: false, error: res.error || "Authentication failed" });
        return false;
      }
      const status = await api.getAuthStatus();
      set({ status, submitting: false, error: null });
      return status.authenticated;
    } catch (err) {
      const msg =
        err instanceof ApiError
          ? err.message
          : err instanceof Error
            ? err.message
            : "Login failed";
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
