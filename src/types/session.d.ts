import 'express-session';

declare module 'express-session' {
  interface SessionData {
    userId?: string;
    /// When `userId` was bound (epoch ms). A session older than the
    /// account's cutoff is destroyed (session-cutoff.ts).
    authAt?: number;
    /// AMR (RFC 8176) values captured at login so id_tokens minted
    /// from this session advertise the authentication strength back
    /// to the RP. Examples: ['pwd'], ['pwd','otp'], ['fido'],
    /// ['magic-link'].
    amr?: string[];
    /// ACR (Authentication Context Class Reference) — set if the
    /// /authorize request asked for a specific level and the user
    /// satisfied it. Surfaced on id_token.acr.
    acr?: string;
    /// The last passkey (WebAuthn) ceremony of this session: who performed
    /// it and when (epoch seconds). Read through sessionAuthn(), which
    /// ignores it for any other account (issue #363).
    passkeyAuth?: { userId: string; at: number };
    /// The password sign-up this browser started (mail-preference and
    /// e-mail verification read it). `userId` is the account waiting for the
    /// address, when there is one; `own` says this browser chose its
    /// password, as opposed to having typed an address that was already
    /// registered. Never a sign-in: nothing reads it as one.
    signup?: { userId: string | null; own: boolean; email: string };
    /// A first factor that succeeded for an account with two-factor on, and
    /// is waiting for the second (auth/second-step/second-step.service.ts).
    /// Never a sign-in: `userId` above stays unset until the code is given.
    secondStep?: import('../auth/second-step/pending-second-step').PendingSecondStep;
  }
}




declare module 'express-serve-static-core' {
  interface Request {
    /** The caller as access/principal.ts resolved it, set by the guard that admitted the request. */
    principal?: import('../access/principal').Principal;
  }
}
