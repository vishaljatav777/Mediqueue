import { Router } from 'express';
import { authenticate, authorize } from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';
import {
  doctorIdParamSchema,
  listDoctorsQuerySchema,
  updateDoctorAvailabilitySchema,
  updateDoctorProfileSchema,
  updateOwnAvailabilitySchema,
} from '../validators/doctor.validator.js';
import { createDoctorController } from '../controllers/doctor.controller.js';

export function createDoctorRouter({
  doctorService,
  authenticateMiddleware = authenticate,
}) {
  const router = Router();
  const controller = createDoctorController(doctorService);

  router.use(authenticateMiddleware);

  router.get(
    '/',
    authorize('admin', 'receptionist', 'doctor'),
    validate(listDoctorsQuerySchema),
    controller.list
  );

  router.patch(
    '/me/availability',
    authorize('doctor'),
    validate(updateOwnAvailabilitySchema),
    controller.updateOwnAvailability
  );

  router.get(
    '/:id',
    authorize('admin', 'receptionist', 'doctor'),
    validate(doctorIdParamSchema),
    controller.getById
  );

  router.patch(
    '/:id/availability',
    authorize('admin', 'receptionist', 'doctor'),
    validate(updateDoctorAvailabilitySchema),
    controller.updateAvailability
  );

  router.patch(
    '/:id',
    authorize('admin'),
    validate(updateDoctorProfileSchema),
    controller.updateProfile
  );

  return router;
}
