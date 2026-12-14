import { resolveOfficeTimezone } from "../lib/time.ts";
import { createMemoryStore, type SeedUser, type Store } from "./store.ts";

export type Clock = () => Date;

export interface AppContext {
  store: Store;
  clock: Clock;
  timezone: string;
}

export interface CreateAppOptions {
  store?: Store;
  /** Fixed or mutable clock for deterministic tests. */
  clock?: Clock;
  timezone?: string;
  seedUsers?: boolean;
  users?: SeedUser[];
}

export function createContext(options: CreateAppOptions = {}): AppContext {
  const store =
    options.store ??
    createMemoryStore({
      seedUsers: options.seedUsers,
      ...(options.users ? { users: options.users } : {}),
    });
  return {
    store,
    clock: options.clock ?? (() => new Date()),
    timezone: resolveOfficeTimezone(options.timezone),
  };
}
