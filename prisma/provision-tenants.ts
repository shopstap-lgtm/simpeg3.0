import { execSync } from 'child_process';
import { PrismaClient } from '@prisma/client';
import bcrypt from 'bcryptjs';
import * as dotenv from 'dotenv';
import { KECAMATAN_LIST } from '../src/config/kecamatan';

dotenv.config();

const MASTER_DB_NAME = process.env.MASTER_DB_NAME || 'simpeg_master';

function buildDbUrl(dbName: string): string {
  const baseUrl = process.env.DATABASE_URL;
  if (!baseUrl) throw new Error('DATABASE_URL is not set in .env');
  const parsed = new URL(baseUrl);
  parsed.pathname = `/${dbName}`;
  if (!parsed.searchParams.has('schema')) parsed.searchParams.set('schema', 'public');
  return parsed.toString();
}

function ensureDatabaseExists(dbName: string) {
  try {
    const check = execSync(`su - postgres -c "psql -lqt" | cut -d '|' -f 1 | grep -qw "${dbName}" && echo EXISTS || echo MISSING`, {
      encoding: 'utf8',
    }).trim();
    if (check !== 'EXISTS') {
      console.log(`[Provision] Creating database ${dbName}...`);
      execSync(`su - postgres -c "createdb ${dbName}"`, { stdio: 'inherit' });
    }
  } catch (err) {
    console.error(`[Provision] Warning ensuring DB ${dbName}:`, err);
  }
}

function pushSchemaToDb(dbUrl: string) {
  execSync('npx prisma db push --skip-generate --accept-data-loss', {
    env: { ...process.env, DATABASE_URL: dbUrl },
    stdio: 'pipe',
  });
}

async function main() {
  const defaultHash = await bcrypt.hash('admin123', 10);

  // 1. Provision Master DB (simpeg_master) & Superadmin Pusat
  console.log(`\n=== Provisioning Master DB: ${MASTER_DB_NAME} ===`);
  ensureDatabaseExists(MASTER_DB_NAME);
  const masterUrl = buildDbUrl(MASTER_DB_NAME);
  pushSchemaToDb(masterUrl);

  const masterClient = new PrismaClient({ datasources: { db: { url: masterUrl } } });
  await masterClient.adminUser.upsert({
    where: { username: 'superadmin_pusat' },
    update: {},
    create: {
      username: 'superadmin_pusat',
      namaLengkap: 'Superadmin Pusat Kab. Bekasi',
      email: 'pusat@simpeg.local',
      passwordHash: defaultHash,
      role: 'SUPER_ADMIN_PUSAT',
      isActive: true,
    },
  });
  await masterClient.$disconnect();
  console.log('[Provision] Master DB & superadmin_pusat ready.');

  // 2. Provision all 23 Kecamatan DBs
  for (const kec of KECAMATAN_LIST) {
    console.log(`=== Provisioning Kecamatan ${kec.nama} (${kec.dbName}) ===`);
    ensureDatabaseExists(kec.dbName);
    const tenantUrl = buildDbUrl(kec.dbName);
    pushSchemaToDb(tenantUrl);

    const client = new PrismaClient({ datasources: { db: { url: tenantUrl } } });
    await client.cmsConfig.upsert({
      where: { id: 'cms-main' },
      update: {},
      create: {
        id: 'cms-main',
        heroBadge: `Portal Resmi Korwil ${kec.nama}`,
        heroTitle: 'Sistem Informasi Manajemen Pegawai',
        heroSubtitle: `Wilayah Pendidikan Kecamatan ${kec.nama}`,
        pengumumanText: `Selamat datang di Portal SIMPEG Kecamatan ${kec.nama}.`,
      },
    });

    const existingAdmins = await client.adminUser.count();
    if (existingAdmins === 0) {
      const kecUsername = `admin_${kec.slug.replace(/-/g, '_')}`;
      await client.adminUser.create({
        data: {
          username: kecUsername,
          namaLengkap: `Superadmin Kecamatan ${kec.nama}`,
          email: `${kecUsername}@simpeg.local`,
          passwordHash: defaultHash,
          role: 'SUPER_ADMIN',
          isActive: true,
        },
      });
    }
    await client.$disconnect();
  }

  console.log('\n✅ Semua 23 database kecamatan + simpeg_master berhasil disiapkan!');
}

main().catch((err) => {
  console.error('[Provision] Fatal error:', err);
  process.exit(1);
});
