import * as crypto from 'crypto';
import type { PrismaService } from '../prisma/prisma.service';
import type { EmailService } from '../email/email.service';
import type { LoggerService } from '../common/logger.service';

interface Deps {
  prisma: PrismaService;
  emailService: EmailService;
  logger: LoggerService;
}

/**
 * If the sign-in is from a device this account has not used before, record
 * the device and send the "new device" mail. The device is a hash of the
 * user agent and the address; neither is stored.
 */
export async function notifyNewDevice(
  { prisma, emailService, logger }: Deps,
  userId: string,
  opts: { userAgent?: string; ip?: string },
): Promise<void> {
  const raw = [opts.userAgent || '', opts.ip || ''].join('|');
  if (!raw.trim()) return;

  const fingerprint = crypto.createHash('sha256').update(raw).digest('hex');

  const existing = await prisma.userKnownDevice.findUnique({
    where: { userId_fingerprint: { userId, fingerprint } },
  });
  if (existing) return;

  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { id: true, email: true, name: true },
  });
  if (!user?.email) return;

  await prisma.userKnownDevice.create({ data: { userId, fingerprint } });

  const deviceInfo = opts.userAgent ? opts.userAgent.replace(/\s+/g, ' ').slice(0, 120) : undefined;

  try {
    const sent = await emailService.sendNewDeviceLogin(
      { email: user.email, name: user.name ?? undefined },
      deviceInfo,
    );
    if (sent) logger.auth('New device login email sent', { userId });
  } catch (error: unknown) {
    logger.error('Failed to send new device email', error instanceof Error ? error.message : undefined, { userId });
  }
}
