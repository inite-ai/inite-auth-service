import { normalizeIp } from '../common/client-ip';
import { subnetOf } from '../common/ip-subnet';
import { requestContext } from '../common/request-context';
import { SECURITY_EVENTS, type SecurityEvent, type SecurityEventRecord } from './catalogue';
import { scrubColumn, scrubDetails, userAgentHash } from './scrub';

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
  targetType?: string | null;
  targetId?: string | null;
}

function detailsOf(event: SecurityEvent, own: Specific): Record<string, unknown> | null {
  return scrubDetails({
    ...event.details,
    grant: own.grant,
    via: own.via,
    action: own.action,
    route: own.route,
    bucket: own.bucket,
    name: own.name,
  });
}

/**
 * An event as it is stored and logged. The address, the user agent and the
 * request id are those of the request in flight (request-context.ts): the
 * address is the one the trusted-proxy walk resolved (client-ip.ts), never a
 * header read here.
 */
export function toSecurityEventRecord(event: SecurityEvent): SecurityEventRecord {
  const meta = SECURITY_EVENTS[event.event];
  const own = event as Specific;
  const ctx = requestContext.get();
  const ip = normalizeIp(event.ip ?? ctx?.ip);
  const actor = event.actor ?? { kind: 'anonymous' as const };
  return {
    event: event.event,
    outcome: own.failed ? 'failure' : meta.outcome,
    reason: scrubColumn(event.reason),
    door: scrubColumn(own.door),
    actorKind: actor.kind,
    actorUserId: scrubColumn(actor.userId),
    actorClientId: scrubColumn(actor.clientId),
    actorAgentId: scrubColumn(actor.agentId),
    onBehalfOfUserId: scrubColumn(actor.onBehalfOfUserId),
    grantId: scrubColumn(actor.grantId),
    subjectUserId: scrubColumn(event.subjectUserId),
    targetType: scrubColumn(own.targetType),
    targetId: scrubColumn(own.targetId),
    orgId: scrubColumn(event.orgId),
    clientId: scrubColumn(event.clientId),
    audience: scrubColumn(event.audience),
    ip,
    ipNet: subnetOf(ip),
    uaHash: userAgentHash(event.userAgent ?? ctx?.userAgent),
    requestId: scrubColumn(ctx?.requestId),
    details: detailsOf(event, own),
  };
}
