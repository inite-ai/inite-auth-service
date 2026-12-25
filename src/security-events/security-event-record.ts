import { normalizeIp } from '../common/client-ip';
import { subnetOf } from '../common/ip-subnet';
import { requestContext } from '../common/request-context';
import { SECURITY_EVENTS, type SecurityEvent, type SecurityEventRecord } from './catalogue';
import { scrubColumn, scrubDetails, userAgentHash } from './scrub';
import { currentAttempt, type AttemptNote } from './attempt';
import { emailRef, plainRef } from './identifier-hash';
import { closedReason } from './reasons';
import type { RefusalReason } from '../common/problem/refusal-reasons';

/** The fields an entry of the catalogue carries beside the common ones. */
interface Specific {
  door?: string;
  grant?: string;
  via?: string;
  action?: string;
  route?: string;
  bucket?: string;
  name?: string;
  failed?: boolean;
  kind?: string;
  rule?: string;
  targetType?: string | null;
  targetId?: string | null;
}

/**
 * What the request noted about the identifier it was given (attempt.ts): a
 * keyed hash and, for an address, its domain. The address itself goes no
 * further than this function.
 */
function identifierOf(note: AttemptNote | undefined): Record<string, string> {
  if (!note) return {};
  const ref = emailRef(note.email) ?? plainRef('wallet', note.wallet);
  if (!ref) return {};
  return { ...ref, identifierKind: note.email ? 'email' : 'wallet' };
}

const defined = (fields: Record<string, string | undefined>): Record<string, string> =>
  Object.fromEntries(Object.entries(fields).filter((entry): entry is [string, string] => !!entry[1]));

function detailsOf(
  event: SecurityEvent,
  own: Specific,
  note: AttemptNote | undefined,
): Record<string, unknown> | null {
  return scrubDetails({
    ...identifierOf(note),
    ...event.details,
    ...(CHALLENGE_REASONS[event.event] && event.reason ? { verifier: event.reason } : {}),
    // A field of the catalogue entry wins over a detail of the same name.
    ...defined({
      kind: own.kind,
      grant: own.grant,
      via: own.via,
      action: own.action,
      route: own.route,
      bucket: own.bucket,
      name: own.name,
      rule: own.rule,
    }),
  });
}

/** A challenge's verifier answers in its own words: those stay in `details.verifier`. */
const CHALLENGE_REASONS: Partial<Record<SecurityEvent['event'], RefusalReason>> = {
  'challenge.failed': 'challenge_failed',
  'challenge.unavailable': 'challenge_unavailable',
};

function reasonOf(event: SecurityEvent): RefusalReason | null {
  return CHALLENGE_REASONS[event.event] ?? closedReason(event.reason);
}

/**
 * An event as it is stored and logged. The address, the user agent and the
 * request id are those of the request in flight (request-context.ts): the
 * address is the one the trusted-proxy walk resolved (client-ip.ts), never a
 * header read here. An event about an attempt on an account also takes what
 * the request noted of it: the account, and the identifier as a keyed hash.
 */
export function toSecurityEventRecord(event: SecurityEvent): SecurityEventRecord {
  const meta = SECURITY_EVENTS[event.event];
  const own = event as Specific;
  const ctx = requestContext.get();
  const ip = normalizeIp(event.ip ?? ctx?.ip);
  const actor = event.actor ?? { kind: 'anonymous' as const };
  const note = meta.attempt ? currentAttempt() : undefined;
  return {
    event: event.event,
    outcome: own.failed ? 'failure' : meta.outcome,
    reason: reasonOf(event),
    door: scrubColumn(own.door),
    actorKind: actor.kind,
    actorUserId: scrubColumn(actor.userId),
    actorClientId: scrubColumn(actor.clientId),
    actorAgentId: scrubColumn(actor.agentId),
    onBehalfOfUserId: scrubColumn(actor.onBehalfOfUserId),
    grantId: scrubColumn(actor.grantId),
    subjectUserId: scrubColumn(event.subjectUserId ?? note?.userId),
    targetType: scrubColumn(own.targetType),
    targetId: scrubColumn(own.targetId),
    orgId: scrubColumn(event.orgId),
    clientId: scrubColumn(event.clientId),
    audience: scrubColumn(event.audience),
    ip,
    ipNet: subnetOf(ip),
    uaHash: userAgentHash(event.userAgent ?? ctx?.userAgent),
    requestId: scrubColumn(ctx?.requestId),
    details: detailsOf(event, own, note),
  };
}
