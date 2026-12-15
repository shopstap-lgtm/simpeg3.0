import { PrismaClient } from '@prisma/client';
import { getKecamatanBySlug } from '../config/kecamatan';
import { getCurrentTenant } from './tenantContext';

const MASTER_DB_NAME = process.env.MASTER_DB_NAME || 'simpeg_master';
const MAX_TENANT_CLIENTS = Number(process.env.MAX_TENANT_CLIENTS || 8);
const PRISMA_CONN_LIMIT = Number(process.env.PRISMA_CONN_LIMIT || 3);

const tenantClients = new Map<string, PrismaClient>();
let masterClient: PrismaClient | null = null;
let defaultClient: PrismaClient | null = null;

function buildDbUrl(dbName: string): string {
  const baseUrl = process.env.DATABASE_URL;
  if (!baseUrl) {
    throw new Error('[Prisma] DATABASE_URL is not set!');
  }

  const parsed = new URL(baseUrl);
  parsed.pathname = `/${dbName}`;
  if (!parsed.searchParams.has('schema')) {
    parsed.searchParams.set('schema', 'public');
  }
  if (!parsed.searchParams.has('connection_limit')) {
    parsed.searchParams.set('connection_limit', String(PRISMA_CONN_LIMIT));
  }
  return parsed.toString();
}

function createClientForDb(dbName: string): PrismaClient {
  return new PrismaClient({
    datasources: {
      db: {
        url: buildDbUrl(dbName),
      },
    },
  });
}

export function getMasterPrisma(): PrismaClient {
  if (!masterClient) {
    masterClient = createClientForDb(MASTER_DB_NAME);
  }
  return masterClient;
}

export function getPrismaForTenant(slug: string): PrismaClient {
  const kec = getKecamatanBySlug(slug);
  if (!kec) {
    throw new Error(`Kecamatan tidak dikenal: ${slug}`);
  }

  const existing = tenantClients.get(kec.slug);
  if (existing) {
    // Refresh LRU order
    tenantClients.delete(kec.slug);
    tenantClients.set(kec.slug, existing);
    return existing;
  }

  if (tenantClients.size >= MAX_TENANT_CLIENTS) {
    const oldestKey = tenantClients.keys().next().value;
    if (oldestKey) {
      const oldestClient = tenantClients.get(oldestKey);
      tenantClients.delete(oldestKey);
      oldestClient?.$disconnect().catch(() => {});
    }
  }

  const client = createClientForDb(kec.dbName);
  tenantClients.set(kec.slug, client);
  return client;
}

export function getCurrentTenantPrisma(): PrismaClient {
  const tenant = getCurrentTenant();
  if (tenant) {
    return getPrismaForTenant(tenant.slug);
  }
  if (!defaultClient) {
    defaultClient = new PrismaClient();
  }
  return defaultClient;
}

/**
 * Dynamic Proxy forwarding all Prisma calls to the active tenant's PrismaClient
 * based on AsyncLocalStorage context.
 */
export const prisma = new Proxy({} as PrismaClient, {
  get(_target, prop) {
    const client = getCurrentTenantPrisma() as any;
    const value = client[prop];
    return typeof value === 'function' ? value.bind(client) : value;
  },
});

export default prisma;
