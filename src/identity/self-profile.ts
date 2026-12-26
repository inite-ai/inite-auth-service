import type { User } from '@prisma/client';
import { asLocale, type Locale } from '../common/locale';
import { readPendingEmailChange, type PendingEmailChange } from './pending-email-change';

/**
 * What an account is shown about itself (`GET /v1/auth/identity/me`).
 *
 * An allow-list, field by field. `users.metadata` is a working blob — it
 * holds the hashes of the two-factor backup codes and whatever a later
 * feature parks there — so it is never returned as it is: only the keys
 * below leave it, each because the account UI reads it.
 */
const METADATA_ALLOWED = ['didPublicKey', 'isAdmin', 'isSuperadmin', 'roles', 'companyId'] as const;

export interface SelfProfile {
  id: string;
  did: string;
  email: string | null;
  emailVerified: boolean;
  name: string | null;
  avatarUrl: string | null;
  bio: string | null;
  location: string | null;
  profession: string | null;
  /** The language of the account's mail; null until one is known. */
  locale: Locale | null;
  pendingEmailChange: PendingEmailChange | null;
  metadata: Record<string, unknown>;
  createdAt: Date;
}

export function selfMetadata(metadata: unknown): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return out;
  const source = metadata as Record<string, unknown>;
  for (const key of METADATA_ALLOWED) {
    if (source[key] !== undefined) out[key] = source[key];
  }
  return out;
}

export function selfProfile(user: User): SelfProfile {
  return {
    id: user.id,
    did: user.did,
    email: user.email,
    emailVerified: user.emailVerified,
    name: user.name,
    avatarUrl: user.avatarUrl,
    // Editable through PUT /profile, so readable here: the account page's
    // form initialises from these.
    bio: user.bio,
    location: user.location,
    profession: user.profession,
    locale: asLocale(user.locale),
    pendingEmailChange: readPendingEmailChange(user),
    metadata: selfMetadata(user.metadata),
    createdAt: user.createdAt,
  };
}
