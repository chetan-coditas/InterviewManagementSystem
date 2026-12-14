import { AppError } from "../../lib/errors.ts";
import { createSessionToken, verifyPassword } from "../../lib/password.ts";
import { validateLogin } from "../../lib/validation.ts";
import type { Role, Session, User } from "../../domain/types.ts";
import type { AppContext } from "../context.ts";
import { findUserByUsername, SESSION_TTL_MS } from "../store.ts";

export interface PublicUser {
  id: string;
  username: string;
  displayName: string;
  role: Role;
}

export interface LoginResult {
  token: string;
  user: PublicUser;
}

export function toPublicUser(user: User): PublicUser {
  return {
    id: user.id,
    username: user.username,
    displayName: user.displayName,
    role: user.role,
  };
}

export function login(ctx: AppContext, input: unknown): LoginResult {
  const { username, password } = validateLogin(input);
  const user = findUserByUsername(ctx.store, username);
  if (!user || !verifyPassword(password, user.passwordSalt, user.passwordHash)) {
    throw new AppError("INVALID_CREDENTIALS", "Invalid username or password.");
  }
  if (!user.active) {
    throw new AppError("ACCOUNT_DISABLED", "This account has been disabled.");
  }
  const now = ctx.clock();
  const session: Session = {
    token: createSessionToken(),
    userId: user.id,
    createdAt: now,
    expiresAt: new Date(now.getTime() + SESSION_TTL_MS),
  };
  ctx.store.sessions.push(session);
  return { token: session.token, user: toPublicUser(user) };
}

export function logout(ctx: AppContext, token: string | null | undefined): void {
  if (!token) return;
  ctx.store.sessions = ctx.store.sessions.filter((session) => session.token !== token);
}

export function userFromToken(ctx: AppContext, token: string | null | undefined): User | null {
  if (!token) return null;
  const session = ctx.store.sessions.find((candidate) => candidate.token === token);
  if (!session) return null;
  if (session.expiresAt.getTime() <= ctx.clock().getTime()) {
    ctx.store.sessions = ctx.store.sessions.filter((candidate) => candidate.token !== token);
    return null;
  }
  const user = ctx.store.users.find((candidate) => candidate.id === session.userId);
  if (!user || !user.active) return null;
  return user;
}

export function requireUser(ctx: AppContext, token: string | null | undefined): User {
  const user = userFromToken(ctx, token);
  if (!user) {
    throw new AppError("UNAUTHENTICATED", "You must sign in to continue.");
  }
  return user;
}

export function requireRole(
  ctx: AppContext,
  token: string | null | undefined,
  roles: readonly Role[],
): User {
  const user = requireUser(ctx, token);
  if (!roles.includes(user.role)) {
    throw new AppError("FORBIDDEN", "Your role is not allowed to perform this action.");
  }
  return user;
}

export const HR_ROLES: readonly Role[] = ["HR_ADMIN"];
export const STAFF_ROLES: readonly Role[] = ["HR_ADMIN", "SECURITY"];

export function assertRole(actor: User, roles: readonly Role[]): void {
  if (!roles.includes(actor.role)) {
    throw new AppError("FORBIDDEN", "Your role is not allowed to perform this action.");
  }
}
