/** The largest single file the server accepts. */
export const MAX_UPLOAD_FILE_BYTES = 512 * 1024 * 1024;

/** How much one upload request carries when several files go together. */
export const UPLOAD_BATCH_BYTES = 128 * 1024 * 1024;
export const UPLOAD_BATCH_FILES = 20;

export interface UploadSkip {
  filename: string;
  reason: string;
}

/**
 * Splits files into groups that each fit one request. Order is kept, and a file over the batch
 * size goes alone.
 */
export function batchUploads<T extends { size: number }>(
  files: readonly T[],
  limits: { bytes?: number; files?: number } = {},
): T[][] {
  const maxBytes = limits.bytes ?? UPLOAD_BATCH_BYTES;
  const maxFiles = limits.files ?? UPLOAD_BATCH_FILES;
  const batches: T[][] = [];
  let current: T[] = [];
  let bytes = 0;
  for (const file of files) {
    if (current.length > 0 && (current.length >= maxFiles || bytes + file.size > maxBytes)) {
      batches.push(current);
      current = [];
      bytes = 0;
    }
    current.push(file);
    bytes += file.size;
  }
  if (current.length > 0) batches.push(current);
  return batches;
}

/**
 * Sends each batch in turn and keeps going when one fails: its files are returned as skipped with
 * the reason. Throws the first error only when no batch got through.
 */
export async function sendUploadBatches<T extends { name: string }, R>(
  batches: readonly T[][],
  send: (batch: T[]) => Promise<R>,
): Promise<{ results: R[]; skipped: UploadSkip[] }> {
  const results: R[] = [];
  const skipped: UploadSkip[] = [];
  let firstError: unknown;
  for (const batch of batches) {
    try {
      results.push(await send(batch));
    } catch (err) {
      firstError ??= err;
      const reason = err instanceof Error ? err.message : String(err);
      for (const file of batch) skipped.push({ filename: file.name, reason });
    }
  }
  if (results.length === 0 && firstError !== undefined) throw firstError;
  return { results, skipped };
}
