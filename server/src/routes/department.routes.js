import { Router } from 'express';
import { authenticate, authorize } from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';
import {
  createDepartmentSchema,
  updateDepartmentSchema,
} from '../validators/department.validator.js';
import { createDepartmentController } from '../controllers/department.controller.js';

export function createDepartmentRouter({ departmentService }) {
  const router = Router();
  const controller = createDepartmentController(departmentService);

  router.get('/', controller.listPublic);
  router.get('/all', authenticate, authorize('admin'), controller.listAll);
  router.post('/', authenticate, authorize('admin'), validate(createDepartmentSchema), controller.create);
  router.patch('/:id', authenticate, authorize('admin'), validate(updateDepartmentSchema), controller.update);

  return router;
}
