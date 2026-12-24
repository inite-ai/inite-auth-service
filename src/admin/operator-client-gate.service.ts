import { BadRequestException, ForbiddenException, Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { SettingsService } from '../common/settings/settings.service';
import type { AuthenticatedUser } from '../auth/authenticated-user';
import { hasFreshPasskey, PASSKEY_STEP_UP_REQUIRED } from '../auth/operator-assurance';
import { operatorClientProblem } from '../oauth/operator-client';

interface ClientWrite {
  allowedScopes?: string[];
  allowedGrants?: string[];
  machineOperator?: boolean;
  operatorClaims?: boolean;
  firstParty?: boolean;
  tokenEndpointAuthMethod?: string;
}

interface ExistingRow {
  allowedScopes: string[];
  allowedGrants: string[];
  machineOperator: boolean;
  operatorClaims: boolean;
  isPublic: boolean;
  firstParty: boolean;
}

const NEW_ROW: ExistingRow = {
  allowedScopes: [],
  allowedGrants: [],
  machineOperator: false,
  operatorClaims: false,
  isPublic: false,
  // A client an administrator registers is first-party unless unticked.
  firstParty: true,
};

/** Only the keys that were actually sent: an absent key keeps what the row has. */
function sent(data: ClientWrite): Partial<ExistingRow> {
  const { tokenEndpointAuthMethod: method, ...fields } = data;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(fields)) {
    if (value !== undefined && key in NEW_ROW) out[key] = value;
  }
  if (method !== undefined) out.isPublic = method === 'none';
  return out as Partial<ExistingRow>;
}

/** The row as it would be after the write. */
function nextRow(clientId: string, data: ClientWrite, existing: ExistingRow | null) {
  return { ...NEW_ROW, ...existing, ...sent(data), clientId };
}

function turnsMarkOn(
  next: { machineOperator: boolean; operatorClaims: boolean },
  existing: ExistingRow | null,
): boolean {
  const machine = next.machineOperator && existing?.machineOperator !== true;
  const claims = next.operatorClaims && existing?.operatorClaims !== true;
  return machine || claims;
}

/**
 * Checked before an OAuth client is created or edited from the admin API
 * (docs/TOKEN-ACCEPTANCE.md, oauth/operator-client.ts):
 *
 *  - operator scopes on client_credentials need the `machineOperator` mark;
 *  - either mark is turned on only by an operator whose token states a
 *    recent passkey ceremony, whether or not OPERATOR_REQUIRES_PASSKEY is on;
 *  - neither mark is ever put on a self-registered client.
 */
@Injectable()
export class OperatorClientGate {
  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: SettingsService,
  ) {}

  async beforeWrite(clientId: string, data: ClientWrite, by: AuthenticatedUser): Promise<void> {
    // Clients are written by a person. No route opens this to a machine
    // (machine-operator.ts); stated here too, where the row is about to change.
    if (by.kind !== 'user') throw new ForbiddenException('Admin access required');
    const existing = await this.prisma.oAuthClient.findUnique({
      where: { clientId },
      select: {
        allowedScopes: true,
        allowedGrants: true,
        machineOperator: true,
        operatorClaims: true,
        isPublic: true,
        firstParty: true,
      },
    });
    const next = nextRow(clientId, data, existing);
    const problem = operatorClientProblem(next);
    if (problem) throw new BadRequestException(problem);

    if (!turnsMarkOn(next, existing)) return;
    if (!hasFreshPasskey(this.settings, { passkeyAt: by.passkeyAt })) {
      throw new ForbiddenException({
        error: PASSKEY_STEP_UP_REQUIRED,
        message: 'Sign in with a passkey (or step up) before marking a client for operator power',
        error_description:
          'Sign in with a passkey (or step up) before marking a client for operator power',
        acr_values: 'phr',
      });
    }
  }
}
