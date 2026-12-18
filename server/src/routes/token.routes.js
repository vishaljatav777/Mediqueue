import { Router } from 'express';
import { authenticate, authorize } from '../middleware/auth.js';
import { createRateLimiter } from '../middleware/rateLimit.js';
import { validate } from '../middleware/validate.js';
import {
  callNextTokenSchema,
  issueTokenSchema,
  listStaffTokensSchema,
  publicQueuesQuerySchema,
  reassignTokenSchema,
  tokenIdParamSchema,
  trackTokenQuerySchema,
  updateTokenStatusSchema,
} from '../validators/token.validator.js';
import { createTokenController } from '../controllers/token.controller.js';

export function createQueuePublicRouter({ tokenService }) {
  const router = Router();
  const controller = createTokenController(tokenService);

  router.get('/public', validate(publicQueuesQuerySchema), controller.listPublicQueues);

  return router;
}

export function createTokenRouter({
  tokenService,
  authenticateMiddleware = authenticate,
}) {
  const router = Router();
  const controller = createTokenController(tokenService);
  const trackRateLimiter = createRateLimiter({
    windowMs: 60 * 1000,
    maxRequests: 60,
    message: 'Too many token lookup requests, please slow down',
  });

  // Public PII-safe tracker
  router.get('/track', trackRateLimiter, validate(trackTokenQuerySchema), controller.trackPublicToken);

  // Protected staff operations
  router.get(
    '/',
    authenticateMiddleware,
    authorize('admin', 'receptionist', 'doctor'),
    validate(listStaffTokensSchema),
    controller.listStaffTokens
  );

  router.post(
    '/',
    authenticateMiddleware,
    authorize('admin', 'receptionist'),
    validate(issueTokenSchema),
    controller.issueToken
  );

  router.post(
    '/call-next',
    authenticateMiddleware,
    authorize('admin', 'receptionist', 'doctor'),
    validate(callNextTokenSchema),
    controller.callNextToken
  );

  router.patch(
    '/:id/status',
    authenticateMiddleware,
    authorize('admin', 'receptionist', 'doctor'),
    validate(updateTokenStatusSchema),
    controller.updateTokenStatus
  );

  router.patch(
    '/:id/reassign',
    authenticateMiddleware,
    authorize('admin', 'receptionist'),
    validate(reassignTokenSchema),
    controller.reassignToken
  );

  router.get(
    '/:id/reassignments',
    authenticateMiddleware,
    authorize('admin', 'receptionist', 'doctor'),
    validate(tokenIdParamSchema),
    controller.listTokenReassignments
  );

  return router;
}
