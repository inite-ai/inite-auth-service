/**
 * Disable an account, give it back, or signal again that it is disabled,
 * from inside the container, for an operator with no browser session.
 *
 *   node dist/cli/scripts/account.js show    --id <uuid>
 *   node dist/cli/scripts/account.js disable --id <uuid> --reason "<why>"           # dry run
 *   node dist/cli/scripts/account.js disable --id <uuid> --reason "<why>" --apply
 *   node dist/cli/scripts/account.js enable  --id <uuid> --reason "<why>" [--apply]
 *   node dist/cli/scripts/account.js signal  --id <uuid> [--apply]
 *
 * It calls AccountStateService, the service behind
 * POST /v1/admin/users/:id/disable and /enable: the state, the refresh
 * tokens, the agents, the browser sessions, the revocation feed, the security
 * event and the audit row are all its work (docs/ACCOUNT-STATE.md). `signal`
 * does everything `disable` does after the state is written, for an account
 * that is already disabled: one whose row was edited by hand.
 *
 * Runs in the production image (compiled by `npm run build`, like
 * superadmin). Without --apply it prints what it would do and writes nothing.
 */

import { standaloneAccountState } from '../src/account/account-state.standalone';
import { isAccountDisabled } from '../src/account/account-state';

const args = process.argv.slice(2);
const opt = (flag: string): string =>
  args.includes(flag) ? (args[args.indexOf(flag) + 1] ?? '') : '';
const USAGE =
  'usage: account.js show|disable|enable|signal --id <uuid> [--reason "<why>"] [--apply]';
const ACTOR = 'cli:scripts/account';
const SELECT = {
  id: true,
  did: true,
  email: true,
  disabledAt: true,
  disabledReason: true,
  passwordHash: true,
  lockoutUntil: true,
  failedLoginCount: true,
} as const;

/** The address with its local part cut: enough to see it is the account meant. */
function masked(email: string | null): string {
  if (!email) return '(no email)';
  const [local = '', domain = ''] = email.split('@');
  return `${local.slice(0, 2)}***@${domain}`;
}

async function main(): Promise<void> {
  const command = args[0] ?? '';
  const id = opt('--id');
  if (!['show', 'disable', 'enable', 'signal'].includes(command) || !id) throw new Error(USAGE);
  const reason = opt('--reason') || null;
  if ((command === 'disable' || command === 'enable') && !reason) {
    throw new Error(`${command} needs --reason "<why>": it is written to the audit log`);
  }

  const { accountState, prisma, close } = await standaloneAccountState();
  try {
    const user = await prisma.user.findUnique({ where: { id }, select: SELECT });
    if (!user) throw new Error('refused: no account has this id');
    const disabled = isAccountDisabled(user);
    console.log(`${user.id}  ${masked(user.email)}  ${disabled ? 'disabled' : 'active'}`);
    if (command === 'show') return;
    if (command === 'enable' && !disabled) throw new Error('refused: the account is not disabled');
    if (command === 'signal' && !disabled) {
      throw new Error('refused: the account is not disabled (use disable)');
    }
    if (!args.includes('--apply')) {
      console.log(`(dry run: --apply would ${command} it)`);
      return;
    }
    const by = { actor: ACTOR, reason };
    if (command === 'disable') {
      const done = await accountState.disable(id, by);
      console.log(`disabled at ${done.disabledAt}`);
    } else if (command === 'enable') {
      await accountState.enable(id, by);
      console.log('enabled');
    } else {
      const done = await accountState.signalDisabled(id, by);
      console.log(
        `signalled${done.feedWritten ? '' : ' (the revocation feed was NOT written: see the log)'}`,
      );
      if (!done.feedWritten) process.exitCode = 1;
    }
  } finally {
    await close();
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
