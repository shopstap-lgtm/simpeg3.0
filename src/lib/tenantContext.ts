import { AsyncLocalStorage } from 'async_hooks';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { Request, RequestHandler } from 'express';
import { KecamatanInfo, getKecamatanBySlug } from '../config/kecamatan';

export const TENANT_COOKIE_NAME = 'simpeg_tenant';

const tenantStorage = new AsyncLocalStorage<KecamatanInfo>();

export function runWithTenant<T>(tenant: KecamatanInfo, fn: () => T): T {
  return tenantStorage.run(tenant, fn);
}

export function setRequestTenant(req: Request, tenant: KecamatanInfo): void {
  (req as any).__tenant = tenant;
}

export function getRequestTenant(req?: Request): KecamatanInfo | null {
  return ((req as any)?.__tenant as KecamatanInfo) || null;
}

export function getCurrentTenant(req?: Request): KecamatanInfo | null {
  return tenantStorage.getStore() || getRequestTenant(req) || null;
}

export function getCurrentTenantSlug(req?: Request): string {
  return getCurrentTenant(req)?.slug || 'default';
}

export function getKecamatanName(req?: Request): string {
  return getCurrentTenant(req)?.nama || 'Kab. Bekasi';
}

/**
 * Wraps an Express middleware (such as Multer) so AsyncLocalStorage tenant
 * context is preserved after stream/callback parsing finishes.
 */
export function preserveTenant(mw: RequestHandler): RequestHandler {
  return (req, res, next) => {
    const tenant = getCurrentTenant(req);
    return mw(req, res, (err?: any) => {
      if (tenant) {
        return runWithTenant(tenant, () => next(err));
      }
      return next(err);
    });
  };
}

/**
 * Wraps a Multer instance's .single(), .array(), .fields(), .any() methods
 * so every upload route preserves the active tenant AsyncLocalStorage context.
 */
export function withTenantMulter<T extends { single: any; array: any; fields: any; any: any }>(m: T): T {
  return {
    single: (...args: any[]) => preserveTenant(m.single(...args)),
    array: (...args: any[]) => preserveTenant(m.array(...args)),
    fields: (...args: any[]) => preserveTenant(m.fields(...args)),
    any: (...args: any[]) => preserveTenant(m.any(...args)),
  } as T;
}

/**
 * Resolves the isolated upload directory for the active kecamatan.
 * Configurable via TENANT_STORAGE_ROOT (e.g., an external USB/SD drive).
 */
export function getTenantUploadsDir(subDir?: string, req?: Request): string {
  const slug = getCurrentTenantSlug(req);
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

export const STANDARD_TENANT_SUBDIRS = [
  'klarifikasi-absen',
  'sikawan',
  'smartsheet',
  'ncr',
  'cuti',
  'surat',
  'live-chat',
  'temp',
] as const;

/**
 * Ensures the standard per-kecamatan storage folder hierarchy exists
 * under storage/tenants/<slug>/uploads/.
 */
export function ensureTenantStandardFolders(req?: Request): string {
  const rootDir = getTenantUploadsDir(undefined, req);
  for (const sub of STANDARD_TENANT_SUBDIRS) {
    const subPath = path.join(rootDir, sub);
    if (!fs.existsSync(subPath)) {
      fs.mkdirSync(subPath, { recursive: true });
    }
  }
  return rootDir;
}

/**
 * Resolves a user-supplied relative path safely inside the active kecamatan's
 * uploads root, preventing path traversal outside the tenant sandbox.
 */
export function resolveSafeTenantPath(
  relativePath: string | undefined | null,
  req?: Request
): { rootDir: string; absPath: string; relPath: string } | null {
  const rootDir = path.resolve(getTenantUploadsDir(undefined, req));
  const cleaned = (relativePath || '')
    .replace(/\\/g, '/')
    .replace(/^\/+|\/+$/g, '');

  if (!cleaned) {
    return { rootDir, absPath: rootDir, relPath: '' };
  }

  const absPath = path.resolve(rootDir, cleaned);
  if (absPath !== rootDir && !absPath.startsWith(rootDir + path.sep)) {
    return null;
  }

  const relPath = path.relative(rootDir, absPath).replace(/\\/g, '/');
  return { rootDir, absPath, relPath };
}

export function resolveTenantFromRequest(req: Request): KecamatanInfo | null {
  const host = (req.headers['x-forwarded-host'] as string) || req.headers.host;
  return resolveTenantFromHeaders(host, req.headers.cookie);
}
