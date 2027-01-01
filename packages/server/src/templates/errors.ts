import type { TemplateMarketErrorCode } from "@cut/shared";

export class TemplateMarketError extends Error {
  constructor(
    readonly code: TemplateMarketErrorCode,
    message: string,
    readonly status: 400 | 404 | 409 | 413 | 422 | 429 | 502 = 400,
  ) {
    super(message);
    this.name = "TemplateMarketError";
  }
}
