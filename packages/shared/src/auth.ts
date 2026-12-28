export interface AuthStatusResponse {
  authenticated: boolean;
  host: string;
  port: number;
  version: string;
  tokenFileHint: string;
  environment: {
    ffmpeg: boolean;
    ffprobe: boolean;
    chromium: boolean;
    git: boolean;
  };
}

export interface LoginRequest {
  token: string;
}

export interface LoginResponse {
  ok: boolean;
  error?: string;
}

export interface WsTicketResponse {
  ticket: string;
  expiresAt: number;
}
