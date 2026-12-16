import { Router } from 'express';
import { authenticate, authorize } from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';
import {
  createDepartmentSchema,
  departmentDoctorsParamsSchema,
  listPublicDepartmentsSchema,
  updateDepartmentSchema,
} from '../validators/department.validator.js';
import { createDepartmentController } from '../controllers/department.controller.js';
import { doctorService as defaultDoctorService } from '../services/doctor.service.js';

export function createDepartmentRouter({
  departmentService,
  doctorService = defaultDoctorService,
  authenticateMiddleware = authenticate,
}) {
  const router = Router();
  const controller = createDepartmentController(departmentService, doctorService);

  router.get('/', validate(listPublicDepartmentsSchema), controller.listPublic);
  router.get('/all', authenticateMiddleware, authorize('admin'), controller.listAll);
  router.get(
    '/:id/doctors',
    authenticateMiddleware,
    authorize('admin', 'receptionist', 'doctor'),
    validate(departmentDoctorsParamsSchema),
    controller.listDoctors
  );
  router.post('/', authenticateMiddleware, authorize('admin'), validate(createDepartmentSchema), controller.create);
  router.patch('/:id', authenticateMiddleware, authorize('admin'), validate(updateDepartmentSchema), controller.update);

  return router;
}
