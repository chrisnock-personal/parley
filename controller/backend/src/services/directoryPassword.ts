// src/services/directoryPassword.ts -the minimum for a directory user's password.
// The same password is the SIP digest secret and the browser client login, so
// a short one can be guessed over the network (#64). Create and reset both
// use this check.
import { createError } from '../middleware/errorHandler';

export const DIRECTORY_PASSWORD_MIN_LENGTH = 8;

export function assertDirectoryPassword(password: unknown): void {
  if (typeof password !== 'string' || password.length < DIRECTORY_PASSWORD_MIN_LENGTH) {
    throw createError(`password must be at least ${DIRECTORY_PASSWORD_MIN_LENGTH} characters`, 400);
  }
}
