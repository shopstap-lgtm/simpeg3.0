import { Request, Response, NextFunction } from 'express';
import { getCurrentTenantSlug } from '../lib/tenantContext';
import { getTenantFeatures, TenantFeatureMap } from '../services/tenantFeatureService';

export async function loadTenantFeatures(req: Request, res: Response, next: NextFunction) {
  const slug = getCurrentTenantSlug();
  const features: TenantFeatureMap = await getTenantFeatures(slug);
  res.locals.tenantFeatures = features;
  res.locals.isFeatureEnabled = (key: string) => features[key] !== false;
  next();
}

export function requireFeature(featureKey: string) {
  return async (req: Request, res: Response, next: NextFunction) => {
    const features: TenantFeatureMap =
      res.locals.tenantFeatures || (await getTenantFeatures(getCurrentTenantSlug()));

    if (features[featureKey] !== false) {
      return next();
    }

    if (req.xhr || req.headers.accept?.includes('application/json') || req.path.startsWith('/api')) {
      return res.status(403).json({
        success: false,
        message: 'Fitur ini dinonaktifkan untuk kecamatan ini.',
      });
    }

    return res.status(403).render('partials/404', {
      title: `Fitur Tidak Tersedia - SIMPEG ${res.locals.kecamatanNama || ''}`,
      page: '403',
      user: (req as any).session?.user || null,
    });
  };
}
