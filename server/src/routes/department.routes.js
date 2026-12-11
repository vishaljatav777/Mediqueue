import { Router } from 'express';
import { authenticate, authorize } from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';
import {
  createDepartmentSchema,
  listPublicDepartmentsSchema,
  updateDepartmentSchema,
} from '../validators/department.validator.js';
import { createDepartmentController } from '../controllers/department.controller.js';

export function createDepartmentRouter({
  departmentService,
  authenticateMiddleware = authenticate,
}) {
  const router = Router();
  const controller = createDepartmentController(departmentService);

  router.get('/', validate(listPublicDepartmentsSchema), controller.listPublic);
  router.get('/all', authenticateMiddleware, authorize('admin'), controller.listAll);
  router.post('/', authenticateMiddleware, authorize('admin'), validate(createDepartmentSchema), controller.create);
  router.patch('/:id', authenticateMiddleware, authorize('admin'), validate(updateDepartmentSchema), controller.update);

  return router;
}
