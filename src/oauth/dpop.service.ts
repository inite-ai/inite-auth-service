import { createHash } from 'crypto';
import { Injectable } from '@nestjs/common';
import * as jose from 'jose';
import { RedisService } from '../common/redis.service';
import { DpopProofError } from './dpop-proof-error';

export { DpopProofError, type DpopFailureReason } from './dpop-proof-error';

/**
 * DPoP (RFC 9449) proof validator.
 *
 * A sender-constrained token is accepted only together with a fresh proof
 * signed by the key the token was bound to. This service performs the checks
 * of RFC 9449 §4.3 on one proof:
 *
 *   1. one header value, a well-formed JWT of bounded size;
 *   2. `typ: dpop+jwt`, an asymmetric `alg` from the allow-list;
 *   3. an embedded public `jwk` (no private or symmetric material) that
 *      verifies the signature;
 *   4. `htm` equals the request method, `htu` one of the URLs this request is
 *      known by (scheme/host case-insensitive, default port, no query);
 *   5. `iat` within ±60 s;
 *   6. `jti` unseen for this key and URL inside the window (Redis, SET NX);
 *   7. at a protected resource: `ath` is the hash of the presented access
 *      token and the key is the one the token is bound to (§4.3 item 12).
 *
 * Returns the RFC 7638 thumbprint that goes into `cnf.jkt`. A failure is a
 * {@link DpopProofError} with a machine-readable `reason`; the proof itself
 * is never logged or echoed.
 */
export interface DpopProofResult {
  jkt: string;
  alg: string;
}

/** What a protected resource additionally checks (RFC 9449 §4.3 item 12). */
export interface DpopResourceBinding {
  /** The access token presented with the proof; `ath` must be its hash. */
  accessToken: string;
  /** The token's `cnf.jkt`; the proof key must have this thumbprint. */
  expectedJkt: string;
}

/** RFC 9449 §4.3 item 5: asymmetric only. Advertised in discovery. */
export const DPOP_SIGNING_ALGS: readonly string[] = ['ES256', 'ES384', 'ES512', 'EdDSA'];

const ALLOWED_ALGS = new Set<string>(DPOP_SIGNING_ALGS);
const IAT_TOLERANCE_S = 60;
/** Longer than the whole iat window (2 × tolerance), so a jti outlives its proof. */
const JTI_TTL_S = 150;
/** A proof is a small JWT; anything larger is refused before parsing. */
const MAX_PROOF_LENGTH = 4096;
const MAX_JTI_LENGTH = 256;
/** JWK members that carry private (RFC 7518 §6.2.2, §6.3.2) or symmetric (§6.4) key material. */
const PRIVATE_JWK_MEMBERS = ['d', 'p', 'q', 'dp', 'dq', 'qi', 'oth', 'k'];
const PUBLIC_KEY_TYPES = new Set(['EC', 'OKP']);

@Injectable()
export class DpopService {
  constructor(private readonly redis: RedisService) {}

  /**
   * Validate a DPoP proof and return its key thumbprint.
   *
   * @param proof  The raw value of the `DPoP` HTTP header.
   * @param method The HTTP method of the request.
   * @param url    The URL(s) the request is known by, query ignored.
   * @param resource Set at a protected resource: the token the proof accompanies.
   */
  // eslint-disable-next-line max-params -- (proof, method, url) is the established call shape; `resource` extends it
  async validate(
    proof: string,
    method: string,
    url: string | readonly string[],
    resource?: DpopResourceBinding,
  ): Promise<DpopProofResult> {
    const { header, payload } = this.decodeProof(proof);
    const { alg, jwk } = this.validateProofHeader(header);
    await this.verifyProofSignature(proof, jwk, alg);
    const htu = this.assertBindings(payload, method, typeof url === 'string' ? [url] : url);
    const jkt = await jose.calculateJwkThumbprint(jwk);
    if (resource) this.assertResourceBinding(payload, jkt, resource);
    await this.assertNotReplayed(payload, jkt, htu);
    return { jkt, alg };
  }

  private decodeProof(proof: string): {
    header: jose.ProtectedHeaderParameters;
    payload: jose.JWTPayload;
  } {
    // Several DPoP header fields reach us joined by a comma (RFC 9449 §4.3 item 1).
    if (typeof proof !== 'string' || proof.length > MAX_PROOF_LENGTH || /[\s,]/.test(proof)) {
      throw new DpopProofError('malformed', 'not a single well-formed JWT');
    }
    try {
      return {
        header: jose.decodeProtectedHeader(proof),
        payload: jose.decodeJwt(proof),
      };
    } catch {
      throw new DpopProofError('malformed', 'not a single well-formed JWT');
    }
  }

  private validateProofHeader(header: jose.ProtectedHeaderParameters): {
    alg: string;
    jwk: jose.JWK;
  } {
    if (header.typ !== 'dpop+jwt') {
      throw new DpopProofError('typ', 'typ must be dpop+jwt');
    }
    const alg = typeof header.alg === 'string' ? header.alg : '';
    if (!ALLOWED_ALGS.has(alg)) {
      throw new DpopProofError('alg', 'alg not allowed');
    }
    const jwk = header.jwk;
    if (!jwk || typeof jwk !== 'object' || !PUBLIC_KEY_TYPES.has(String(jwk.kty))) {
      throw new DpopProofError('jwk', 'jwk header missing or not a public EC/OKP key');
    }
    if (PRIVATE_JWK_MEMBERS.some((member) => member in jwk)) {
      throw new DpopProofError('jwk', 'jwk must not contain private parameters');
    }
    return { alg, jwk };
  }

  private async verifyProofSignature(proof: string, jwk: jose.JWK, alg: string): Promise<void> {
    let key: Awaited<ReturnType<typeof jose.importJWK>>;
    try {
      key = await jose.importJWK(jwk, alg);
    } catch {
      throw new DpopProofError('jwk', 'jwk is not a usable public key');
    }
    try {
      // iat is checked below against our own window; `exp`/`nbf`, if a client
      // adds them, are honoured by jose.
      await jose.jwtVerify(proof, key, { algorithms: [alg] });
    } catch {
      throw new DpopProofError('signature', 'signature invalid');
    }
  }

  /** htm, htu and iat; returns the normalised URL the proof was made for. */
  private assertBindings(
    payload: jose.JWTPayload,
    method: string,
    urls: readonly string[],
  ): string {
    if (typeof payload.htm !== 'string' || payload.htm !== method.toUpperCase()) {
      throw new DpopProofError('htm', 'htm mismatch');
    }
    const htu = typeof payload.htu === 'string' ? normaliseHtu(payload.htu) : null;
    if (!htu || !urls.some((url) => normaliseHtu(url) === htu)) {
      throw new DpopProofError('htu', 'htu mismatch');
    }
    const now = Math.floor(Date.now() / 1000);
    const iat = payload.iat;
    if (typeof iat !== 'number' || !Number.isFinite(iat) || Math.abs(now - iat) > IAT_TOLERANCE_S) {
      throw new DpopProofError('iat', 'iat outside freshness window');
    }
    return htu;
  }

  private assertResourceBinding(
    payload: jose.JWTPayload,
    jkt: string,
    resource: DpopResourceBinding,
  ): void {
    const ath = createHash('sha256').update(resource.accessToken, 'ascii').digest('base64url');
    if (payload.ath !== ath) {
      throw new DpopProofError('ath', 'ath does not match the access token');
    }
    if (jkt !== resource.expectedJkt) {
      throw new DpopProofError('key_mismatch', 'key is not the one the token is bound to');
    }
  }

  /** Single use of a jti per key and URL within the window (RFC 9449 §11.1). */
  private async assertNotReplayed(payload: jose.JWTPayload, jkt: string, htu: string): Promise<void> {
    const jti = payload.jti;
    if (typeof jti !== 'string' || jti.length === 0 || jti.length > MAX_JTI_LENGTH) {
      throw new DpopProofError('jti', 'jti required');
    }
    // Only a hash is stored: bounded key size whatever the client sent.
    const digest = createHash('sha256').update(`${htu}\n${jti}`).digest('base64url');
    const fresh = await this.redis.setIfAbsent(`dpop:jti:${jkt}:${digest}`, '1', JTI_TTL_S);
    if (!fresh) throw new DpopProofError('replayed', 'replayed');
  }
}

/**
 * RFC 9449 §4.3: compare without query and fragment, after syntax- and
 * scheme-based normalisation (the URL parser lower-cases scheme and host and
 * drops a default port). The path stays case-sensitive.
 */
function normaliseHtu(value: string): string | null {
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    return `${url.protocol}//${url.host}${url.pathname}`;
  } catch {
    return null;
  }
}
