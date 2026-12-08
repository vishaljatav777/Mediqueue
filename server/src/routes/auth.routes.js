import { Router } from 'express';
import { authenticate, authorize } from '../middleware/auth.js';
import { createRateLimiter } from '../middleware/rateLimit.js';
import { validate } from '../middleware/validate.js';
import {
  createStaffSchema,
  loginSchema,
  updateStaffStatusSchema,
} from '../validators/auth.validator.js';
import { createAuthController } from '../controllers/auth.controller.js';

export function createAuthRouter({ authService }) {
  const router = Router();
  const controller = createAuthController(authService);
  const loginRateLimiter = createRateLimiter({
    windowMs: 15 * 60 * 1000,
    maxRequests: 20,
    message: 'Too many login attempts, please try again later',
  });

  router.post('/login', loginRateLimiter, validate(loginSchema), controller.login);
  router.get('/me', authenticate, controller.me);

  return router;
}

export function createStaffRouter({ authService }) {
  const router = Router();
  const controller = createAuthController(authService);

  router.use(authenticate, authorize('admin'));
  router.get('/', controller.listStaff);
  router.post('/', validate(createStaffSchema), controller.createStaff);
  router.patch('/:id/status', validate(updateStaffStatusSchema), controller.updateStaffStatus);

  return router;
}
