// Turns a failed call to log-reader into an error the Health page can show
// (issue #106). The log-reader sends its own plain-words reason for a missing
// podman socket as JSON `{ error }`; pass that through. Anything else keeps a
// short status note.
import { createError, AppError } from '../middleware/errorHandler';

export const LOG_READER_UNAVAILABLE = 'log_reader_unavailable';

export function logReaderStatusError(statusCode: number, body: string): AppError {
  let detail = '';
  try {
    const parsed = JSON.parse(body) as { error?: unknown };
    if (typeof parsed.error === 'string') detail = parsed.error;
  } catch { /* not JSON: keep the status note only */ }
  if (statusCode === 503 && detail) return createError(detail, 503, LOG_READER_UNAVAILABLE);
  return createError(`Container logs failed (log-reader HTTP ${statusCode}).${detail ? ` ${detail}` : ''}`, 502, LOG_READER_UNAVAILABLE);
}

export function logReaderUnreachableError(message: string): AppError {
  return createError(
    `The log reader is not reachable (${message}). Check that the parley-log-reader container is running.`,
    503,
    LOG_READER_UNAVAILABLE,
  );
}
