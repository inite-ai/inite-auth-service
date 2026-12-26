import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import * as bcrypt from 'bcryptjs';
import * as crypto from 'crypto';

const prisma = new PrismaClient({
  adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }),
});

function generateDidKey(): string {
  const { publicKey } = crypto.generateKeyPairSync('ed25519', {
    publicKeyEncoding: { type: 'spki', format: 'der' },
    privateKeyEncoding: { type: 'pkcs8', format: 'der' },
  });

  // Simple base58 encoding
  const publicKeyBase58 = Buffer.from(publicKey).toString('base64url');
  return `did:key:z${publicKeyBase58}`;
}

async function createAdminUser() {
  // Stored in lower case, like every address (src/common/email-identity.ts).
  const adminEmail = (process.env.ADMIN_EMAIL || 'admin@example.com').trim().toLowerCase();
  const adminPassword = process.env.ADMIN_PASSWORD;
  const adminName = process.env.ADMIN_NAME || 'Admin';

  // No default password — a guessable admin credential on an auth service
  // is unacceptable. Require the operator to provide one explicitly.
  if (!adminPassword || adminPassword.length < 12) {
    console.error(
      '❌ ADMIN_PASSWORD env var is required and must be at least 12 characters.\n' +
        '   Generate one with:  openssl rand -base64 24\n' +
        '   Then run:  ADMIN_PASSWORD=<value> npm run create-admin',
    );
    process.exit(1);
  }

  // Check if admin already exists
  const existing = await prisma.$queryRaw<unknown[]>`SELECT 1 FROM "users" WHERE lower("email") = ${adminEmail} LIMIT 1`;

  if (existing.length > 0) {
    console.log('✅ Admin user already exists');
    console.log(`Email: ${adminEmail}`);
    await prisma.$disconnect();
    return;
  }

  // Generate DID
  const did = generateDidKey();

  // Hash password
  const passwordHash = await bcrypt.hash(adminPassword, 10);

  // Create admin user
  await prisma.user.create({
    data: {
      did,
      email: adminEmail,
      emailVerified: true,
      name: adminName,
      passwordHash,
      metadata: {
        roles: ['user', 'admin', 'superadmin'],
        isAdmin: true,
        // The platform signal (src/admin/admin-scope.ts): `admin` alone, with
        // no companyId, opens nothing.
        isSuperadmin: true,
      },
    },
  });

  console.log('🎉 Admin user created successfully!');
  console.log('');
  console.log(`Email: ${adminEmail}`);
  console.log(`DID: ${did}`);
  console.log('');
  console.log('⚠️  Sign in with the ADMIN_PASSWORD you provided, then change it.');

  await prisma.$disconnect();
}

createAdminUser().catch((error) => {
  console.error('❌ Error creating admin user:', error);
  process.exit(1);
});
