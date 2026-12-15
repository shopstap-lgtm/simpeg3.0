import { Router } from 'express';
import { pusatController, requireCentralAdmin } from '../controllers/pusatController';

const router = Router();

router.get('/login', pusatController.showLogin);
router.post('/login', pusatController.login);
router.get('/logout', pusatController.logout);

router.get('/', requireCentralAdmin, pusatController.dashboard);
router.get('/fitur', requireCentralAdmin, pusatController.showFeatures);
router.get('/fitur/:slug', requireCentralAdmin, pusatController.showFeatures);
router.post('/fitur/:slug', requireCentralAdmin, pusatController.saveFeatures);
router.get('/masuk/:slug', requireCentralAdmin, pusatController.enterKecamatan);
router.post('/kecamatan/:slug/admin', requireCentralAdmin, pusatController.createKecamatanAdmin);

export default router;
