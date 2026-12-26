import { Prisma } from '@prisma/client';

/**
 * Writes to `users.metadata` from flows an account triggers itself.
 *
 * The blob also holds what makes an account an operator (`isSuperadmin`,
 * `isAdmin`, `companyId`, `roles`) and what marks a demo persona (`isDemo`).
 * A flow that read the blob, changed its own key and wrote the whole object
 * back could restore a privilege an operator removed in between. So no
 * account-triggered flow writes the object: it sets ONE key it owns, in the
 * database, in a single statement, and the keys it may name are listed here.
 * The privilege keys are written by the admin API and the partner-role door
 * only.
 */
export const PRIVILEGE_METADATA_KEYS = [
  'isSuperadmin',
  'isAdmin',
  'companyId',
  'roles',
  'isDemo',
] as const;

/** Keys an account's own flows may set. */
export const ACCOUNT_OWNED_METADATA_KEYS = ['backupCodes'] as const;
export type AccountOwnedMetadataKey = (typeof ACCOUNT_OWNED_METADATA_KEYS)[number];

interface RawExecutor {
  $executeRaw(query: Prisma.Sql): Promise<number>;
}

export async function setAccountMetadataKey(
  prisma: RawExecutor,
  userId: string,
  entry: { key: AccountOwnedMetadataKey; value: Prisma.InputJsonValue },
): Promise<void> {
  if (!(ACCOUNT_OWNED_METADATA_KEYS as readonly string[]).includes(entry.key)) {
    throw new Error(`users.metadata.${String(entry.key)} is not written by an account's own flow`);
  }
  const value = JSON.stringify(entry.value);
  await prisma.$executeRaw(Prisma.sql`
    UPDATE "users"
       SET "metadata" = jsonb_set(
             CASE WHEN jsonb_typeof("metadata") = 'object' THEN "metadata" ELSE '{}'::jsonb END,
             ARRAY[${entry.key}]::text[],
             ${value}::jsonb,
             true
           ),
           "updatedAt" = NOW()
     WHERE "id" = ${userId}::uuid`);
}

/**
 * Takes one recovery-code hash out of `backupCodes`, in one statement that
 * changes the row only while it still holds that hash. True when this call
 * removed it: of requests presenting the same code together, one gets true.
 * (Reading the list, dropping an element and writing the list back let both
 * through, and could write back a list an operator had just emptied.)
 */
export async function removeBackupCodeHash(
  prisma: RawExecutor,
  userId: string,
  hash: string,
): Promise<boolean> {
  const removed = await prisma.$executeRaw(Prisma.sql`
    UPDATE "users"
       SET "metadata" = jsonb_set("metadata", '{backupCodes}', ("metadata"->'backupCodes') - ${hash}::text),
           "updatedAt" = NOW()
     WHERE "id" = ${userId}::uuid
       AND jsonb_typeof("metadata"->'backupCodes') = 'array'
       AND ("metadata"->'backupCodes') @> jsonb_build_array(${hash}::text)`);
  return removed === 1;
}
