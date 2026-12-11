import { Router } from 'express';
import { authenticate, authorize } from '../middleware/auth.js';
import { createRateLimiter } from '../middleware/rateLimit.js';
import { validate } from '../middleware/validate.js';
import {
  changePasswordSchema,
  createStaffSchema,
  loginSchema,
  resetStaffPasswordSchema,
  revokeStaffTokensSchema,
  updateStaffStatusSchema,
} from '../validators/auth.validator.js';
import { createAuthController } from '../controllers/auth.controller.js';

export function createAuthRouter({
  authService,
  authenticateMiddleware = authenticate,
}) {
  const router = Router();
  const controller = createAuthController(authService);
  const loginRateLimiter = createRateLimiter({
    windowMs: 15 * 60 * 1000,
    maxRequests: 20,
    message: 'Too many login attempts, please try again later',
  });

  router.post('/login', loginRateLimiter, validate(loginSchema), controller.login);
  router.get('/me', authenticateMiddleware, controller.me);
  router.post('/logout', authenticateMiddleware, controller.logout);
  router.post('/logout-all', authenticateMiddleware, controller.logoutAll);
  router.post(
    '/change-password',
    authenticateMiddleware,
    validate(changePasswordSchema),
    controller.changePassword
  );

  return router;
}

export function createStaffRouter({
  authService,
  authenticateMiddleware = authenticate,
}) {
  const router = Router();
  const controller = createAuthController(authService);

  router.use(authenticateMiddleware, authorize('admin'));
  router.get('/', controller.listStaff);
  router.post('/', validate(createStaffSchema), controller.createStaff);
  router.patch('/:id/status', validate(updateStaffStatusSchema), controller.updateStaffStatus);
  router.patch('/:id/password', validate(resetStaffPasswordSchema), controller.resetPassword);
  router.post('/:id/revoke-tokens', validate(revokeStaffTokensSchema), controller.revokeTokens);

  return router;
}
