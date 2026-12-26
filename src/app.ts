import express, { Express, Request, Response, NextFunction } from 'express';
import path from 'path';
import fs from 'fs';
import cors from 'cors';
import compression from 'compression';
import session from 'express-session';
import dotenv from 'dotenv';
import publicRoutes from './routes/publicRoutes';
import adminRoutes from './routes/adminRoutes';
import pusatRoutes from './routes/pusatRoutes';
import { presenceService } from './services/presenceService';
import { loadTenantFeatures } from './middleware/featureMiddleware';
import { KECAMATAN_LIST, getKecamatanBySlug } from './config/kecamatan';
import {
  TENANT_COOKIE_NAME,
  getTenantUploadsDir,
  isCentralHost,
  resolveSafeTenantPath,
  resolveTenantFromRequest,
  runWithTenant,
  setRequestTenant,
} from './lib/tenantContext';

dotenv.config();

export function createApp(): Express {
  const app = express();

  // Enable trust proxy (essential for Vercel / reverse proxy HTTPS session cookies)
  app.set('trust proxy', 1);

  // 1. HTTP Gzip/Brotli Compression (Reduces payload size by up to 75%)
  app.use(compression());

  // 2. Express Session Configuration (Optimized for Serverless + Vercel)
  app.use(
    session({
      secret: process.env.SESSION_SECRET || 'simpeg_cibitung_super_secret_session_key_2026',
      resave: false,
      saveUninitialized: false,
      proxy: true,
      cookie: {
        secure: process.env.NODE_ENV === 'production',
        sameSite: 'lax',
        maxAge: 7 * 24 * 60 * 60 * 1000 // 7 Days
      }
    })
  );

  // 3. Essential Request Middlewares
  app.use(cors());
  app.use(express.json({ limit: '50mb' }));
  app.use(express.urlencoded({ limit: '50mb', extended: true }));

  // 4. Optimized Static Assets Delivery with Client-Side Caching
  const cwd = process.cwd();
  const publicPath = fs.existsSync(path.join(cwd, 'public'))
    ? path.join(cwd, 'public')
    : path.join(__dirname, '..', 'public');

  console.log('[App] cwd:', cwd);
  console.log('[App] __dirname:', __dirname);
  console.log('[App] publicPath:', publicPath, '| exists:', fs.existsSync(publicPath));

  const staticMiddleware = express.static(publicPath, {
    maxAge: process.env.NODE_ENV === 'production' ? '7d' : '1h',
    etag: true
  });

  app.use((req: Request, res: Response, next: NextFunction) => {
    if (req.path.startsWith('/uploads')) {
      return next();
    }
    return staticMiddleware(req, res, next);
  });

  // Expose local browser vendor assets for DOCX preview/PDF print (no external CDN dependency)
  const jszipDist = path.join(cwd, 'node_modules', 'jszip', 'dist');
  if (fs.existsSync(jszipDist)) {
    app.use('/vendor/jszip', express.static(jszipDist, { maxAge: '7d' }));
  }
  const docxPreviewDist = path.join(cwd, 'node_modules', 'docx-preview', 'dist');
  if (fs.existsSync(docxPreviewDist)) {
    app.use('/vendor/docx-preview', express.static(docxPreviewDist, { maxAge: '7d' }));
  }

  // 5. View Engine Setup (EJS) with robust path resolution for Vercel Serverless
  const candidatePaths = [
    path.join(cwd, 'src', 'views'),
    path.join(cwd, 'views'),
    path.join(__dirname, 'views'),
    path.join(__dirname, '..', 'src', 'views'),
    path.join(__dirname, '..', 'views'),
  ];

  let viewsPath = candidatePaths[0];
  for (const candidate of candidatePaths) {
    if (fs.existsSync(candidate)) {
      viewsPath = candidate;
      break;
    }
  }

  console.log('[App] viewsPath:', viewsPath, '| exists:', fs.existsSync(viewsPath));

  app.set('views', viewsPath);
  app.set('view engine', 'ejs');

  // 5a. Android TWA Digital Asset Links (Before Tenant Isolation Middleware)
  app.get('/.well-known/assetlinks.json', (_req: Request, res: Response) => {
    const packageName = process.env.ANDROID_PACKAGE_NAME || 'id.bekasikab.simpeg.twa';
    const rawFingerprints = process.env.ANDROID_SHA256_FINGERPRINT || '';
    const sha256Fingerprints = rawFingerprints
      .split(',')
      .map(s => s.trim())
      .filter(Boolean);

    res.setHeader('Content-Type', 'application/json');
    if (sha256Fingerprints.length === 0) {
      return res.json([]);
    }

    return res.json([
      {
        relation: ['delegate_permission/common.handle_all_urls'],
        target: {
          namespace: 'android_app',
          package_name: packageName,
          sha256_cert_fingerprints: sha256Fingerprints,
        },
      },
    ]);
  });

  // 5b. Multi-Kecamatan Portal, Switcher & Pusat Routes (Before Tenant Isolation Middleware)
  app.get('/pilih-kecamatan', (req: Request, res: Response) => {
    const nextPath = typeof req.query.next === 'string' && req.query.next.startsWith('/') ? req.query.next : '/';
    res.render('portal-kecamatan', {
      title: 'Pilih Kecamatan - SIMPEG Kabupaten Bekasi',
      kecamatanList: KECAMATAN_LIST,
      nextPath,
    });
  });

  app.get('/kec/:slug', (req: Request, res: Response) => {
    const kec = getKecamatanBySlug(req.params.slug);
    if (!kec) {
      return res.redirect('/pilih-kecamatan');
    }
    res.cookie(TENANT_COOKIE_NAME, kec.slug, {
      httpOnly: false,
      sameSite: 'lax',
      maxAge: 30 * 24 * 60 * 60 * 1000,
    });
    const nextPath =
      typeof req.query.next === 'string' && req.query.next.startsWith('/')
        ? req.query.next
        : '/';
    return res.redirect(nextPath);
  });

  app.use('/pusat', pusatRoutes);

  // 5c. Tenant Isolation Middleware (DB + Upload Storage per Kecamatan)
  app.use((req: Request, res: Response, next: NextFunction) => {
    const host = (req.headers['x-forwarded-host'] as string) || req.headers.host;
    if (isCentralHost(host) && req.path === '/') {
      return res.redirect('/pusat');
    }

    const tenant = resolveTenantFromRequest(req);
    if (!tenant) {
      const nextTarget = req.originalUrl && req.originalUrl !== '/' ? req.originalUrl : '/';
      if (req.path === '/' || req.path === '/admin/login') {
        return res.render('portal-kecamatan', {
          title: 'Pilih Kecamatan - SIMPEG Kabupaten Bekasi',
          kecamatanList: KECAMATAN_LIST,
          nextPath: nextTarget,
        });
      }
      return res.redirect(`/pilih-kecamatan?next=${encodeURIComponent(nextTarget)}`);
    }

    setRequestTenant(req, tenant);
    res.locals.currentKecamatan = tenant;
    res.locals.kecamatanNama = tenant.nama;
    res.locals.kecamatanSlug = tenant.slug;
    res.locals.kecamatanList = KECAMATAN_LIST;
    return runWithTenant(tenant, () => next());
  });

  // 5d. Load Pusat Feature Toggles per Kecamatan
  app.use(loadTenantFeatures);

  // 5e. Tenant-Isolated Static Routes for /uploads/ncr/* and /uploads/*
  app.get('/uploads/ncr/:filename', (req: Request, res: Response) => {
    const filename = path.basename(req.params.filename);
    const filePath = path.join(getTenantUploadsDir('ncr'), filename);
    if (fs.existsSync(filePath)) {
      res.setHeader('Content-Type', filename.endsWith('.pdf') ? 'application/pdf' : 'application/octet-stream');
      res.setHeader('Content-Disposition', `inline; filename="${filename}"`);
      return res.sendFile(filePath);
    }
    return res.status(404).send('Dokumen NCR tidak ditemukan.');
  });

  app.get('/uploads/*', (req: Request, res: Response) => {
    const rawRel = decodeURIComponent((req.params as any)[0] || '');
    const resolved = resolveSafeTenantPath(rawRel, req);
    if (!resolved || !resolved.relPath) {
      return res.status(404).send('Dokumen tidak ditemukan.');
    }

    if (fs.existsSync(resolved.absPath) && fs.statSync(resolved.absPath).isFile()) {
      const ext = path.extname(resolved.absPath).toLowerCase();
      const mimeMap: Record<string, string> = {
        '.pdf': 'application/pdf',
        '.png': 'image/png',
        '.jpg': 'image/jpeg',
        '.jpeg': 'image/jpeg',
        '.webp': 'image/webp',
        '.gif': 'image/gif',
        '.svg': 'image/svg+xml',
        '.mp4': 'video/mp4',
        '.webm': 'video/webm',
        '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        '.xls': 'application/vnd.ms-excel',
        '.csv': 'text/csv',
        '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        '.doc': 'application/msword',
        '.txt': 'text/plain; charset=utf-8',
        '.zip': 'application/zip',
      };
      res.setHeader('Content-Type', mimeMap[ext] || 'application/octet-stream');
      res.setHeader('Content-Disposition', `inline; filename="${path.basename(resolved.absPath)}"`);
      return res.sendFile(resolved.absPath);
    }
    return res.status(404).send('Dokumen tidak ditemukan.');
  });

  // 5e. Lightweight Real-time Presence Tracking & User Context Middleware
  app.use((req: Request, res: Response, next: NextFunction) => {
    res.locals.user = (req as any).session?.user || null;

    if (
      req.method === 'GET' &&
      !req.path.startsWith('/api') &&
      !req.path.startsWith('/uploads') &&
      !req.path.match(/\.(css|js|png|jpg|jpeg|gif|svg|ico|woff|woff2|ttf|map)$/i)
    ) {
      const isUserAdmin = !!(req.session as any)?.user;
      const clientId = (req.session as any)?.id || req.ip || 'visitor';
      presenceService.recordPing(clientId, isUserAdmin ? 'ADMIN' : 'PUBLIC', req.path);
    }
    next();
  });

  // 6. Mount Application Routes
  app.use('/', publicRoutes);
  app.use('/admin', adminRoutes);

  // 7. Global Express Error Handler (catches async errors in routes & Multer errors)
  app.use((err: any, req: Request, res: Response, _next: NextFunction) => {
    console.error('[App] Express error handler caught:', err.message);

    if (err.code === 'LIMIT_FILE_SIZE' || (err.name === 'MulterError' && err.message?.includes('File too large'))) {
      if ((req as any).session) {
        (req as any).session.toast = {
          type: 'error',
          message: 'Gagal upload: Ukuran file melebihi batas maksimal 1MB!'
        };
      }
      const backUrl = req.headers.referer || '/';
      return res.redirect(backUrl);
    }

    if (!res.headersSent) {
      res.status(500).json({
        error: 'Internal Server Error',
        message: err.message,
      });
    }
  });

  // 8. 404 Not Found Handler
  app.use((req: Request, res: Response) => {
    console.log('[App] 404 for:', req.url);
    try {
      res.status(404).render('partials/404', {
        title: `Halaman Tidak Ditemukan - SIMPEG Korwil ${res.locals.kecamatanNama || 'Kab. Bekasi'}`,
        page: '404',
        user: (req as any).session?.user || null
      });
    } catch (renderErr) {
      console.error('[App] 404 render failed:', renderErr);
      res.status(404).send('404 - Page Not Found');
    }
  });

  return app;
}
