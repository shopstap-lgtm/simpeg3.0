import { AsyncLocalStorage } from 'async_hooks';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { Request } from 'express';
import { KecamatanInfo, getKecamatanBySlug } from '../config/kecamatan';

export const TENANT_COOKIE_NAME = 'simpeg_tenant';

const tenantStorage = new AsyncLocalStorage<KecamatanInfo>();

export function runWithTenant<T>(tenant: KecamatanInfo, fn: () => T): T {
  return tenantStorage.run(tenant, fn);
}

export function getCurrentTenant(): KecamatanInfo | null {
  return tenantStorage.getStore() || null;
}

export function getCurrentTenantSlug(): string {
  return getCurrentTenant()?.slug || 'default';
}

export function getKecamatanName(): string {
  return getCurrentTenant()?.nama || 'Kab. Bekasi';
}

/**
 * Resolves the isolated upload directory for the active kecamatan.
 * Configurable via TENANT_STORAGE_ROOT (e.g., an external USB/SD drive).
 */
export function getTenantUploadsDir(subDir?: string): string {
  const slug = getCurrentTenantSlug();
  const storageRoot =
    process.env.TENANT_STORAGE_ROOT ||
    path.resolve(process.cwd(), 'storage', 'tenants');

  const targetDir = subDir
    ? path.join(storageRoot, slug, 'uploads', subDir)
    : path.join(storageRoot, slug, 'uploads');

  try {
    if (!fs.existsSync(targetDir)) {
      fs.mkdirSync(targetDir, { recursive: true });
    }
    fs.accessSync(targetDir, fs.constants.W_OK);
    return targetDir;
  } catch {
    const tmpDir = subDir
      ? path.join(os.tmpdir(), 'simpeg-tenants', slug, 'uploads', subDir)
      : path.join(os.tmpdir(), 'simpeg-tenants', slug, 'uploads');
    if (!fs.existsSync(tmpDir)) {
      fs.mkdirSync(tmpDir, { recursive: true });
    }
    return tmpDir;
  }
}

export function parseCookieValue(cookieHeader: string | undefined, name: string): string | null {
  if (!cookieHeader) return null;
  const parts = cookieHeader.split(';');
  for (const part of parts) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    if (key === name) {
      return decodeURIComponent(part.slice(idx + 1).trim());
    }
  }
  return null;
}

export function isCentralHost(hostHeader: string | undefined): boolean {
  if (!hostHeader) return false;
  const hostname = hostHeader.split(':')[0].toLowerCase().trim();
  const firstLabel = hostname.split('.')[0];
  return firstLabel === 'hq' || firstLabel === 'pusat';
}

/**
 * Resolves a tenant from:
 * 1. Subdomain (e.g., cibitung.example.com -> cibitung)
 * 2. Cookie `simpeg_tenant`
 */
export function resolveTenantFromHeaders(
  hostHeader: string | undefined,
  cookieHeader: string | undefined
): KecamatanInfo | null {
  if (hostHeader) {
    const hostname = hostHeader.split(':')[0].toLowerCase().trim();
    const firstLabel = hostname.split('.')[0];
    const fromSubdomain = getKecamatanBySlug(firstLabel);
    if (fromSubdomain) {
      return fromSubdomain;
    }
  }

  const fromCookie = getKecamatanBySlug(parseCookieValue(cookieHeader, TENANT_COOKIE_NAME));
  if (fromCookie) {
    return fromCookie;
  }

  return null;
}

export function resolveTenantFromRequest(req: Request): KecamatanInfo | null {
  const host = (req.headers['x-forwarded-host'] as string) || req.headers.host;
  return resolveTenantFromHeaders(host, req.headers.cookie);
}
