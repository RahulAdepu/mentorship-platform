import { eq } from 'drizzle-orm';
import type { DrizzleDb } from '../db/drizzle';
import * as schema from '../db/schema';

type UserRow = typeof schema.users.$inferSelect;

/**
 * The account an email signs in to: the account whose email it is, else the account it is an alias
 * of (the old address of an account merged into it; migration 0012, docs/ACCOUNT_MERGE.md).
 * `email` must already be canonical (normalizeEmail). Both columns are COLLATE NOCASE.
 */
export async function findUserByLoginEmail(db: DrizzleDb, email: string): Promise<UserRow | undefined> {
  const direct = await db.select().from(schema.users).where(eq(schema.users.email, email)).get();
  if (direct) return direct;
  return aliasOwner(db, email);
}

/** The account an address is an alias of, if any. */
export async function aliasOwner(db: DrizzleDb, email: string): Promise<UserRow | undefined> {
  const row = await db
    .select({ user: schema.users })
    .from(schema.userEmailAliases)
    .innerJoin(schema.users, eq(schema.users.id, schema.userEmailAliases.userId))
    .where(eq(schema.userEmailAliases.email, email))
    .get();
  return row?.user;
}

export async function listAliases(db: DrizzleDb, userId: string): Promise<string[]> {
  const rows = await db
    .select({ email: schema.userEmailAliases.email })
    .from(schema.userEmailAliases)
    .where(eq(schema.userEmailAliases.userId, userId))
    .orderBy(schema.userEmailAliases.createdAt)
    .all();
  return rows.map((r) => r.email);
}

/** 409 text when an address is already another account's sign-in alias. */
export const aliasTakenMessage = (email: string, owner: { email: string }) =>
  `${email} is a sign-in address of ${owner.email} (from an account merge). Use another address.`;
