/**
 * Document routes.
 */

const Router = require('express').Router;
const { z } = require('zod');
const {
  uploadController,
  listController,
  getController,
  updateController,
  deleteController,
  downloadUrlController,
  reprocessController,
  processDocumentController,
  setProcessingController,
  setIndexedController,
  setErrorController,
} = require('../controllers/documentController');
const { authenticate } = require('../middleware/auth');
const { requireRole, requireMembership } = require('../middleware/rbac');
const { authenticateInternalService } = require('../middleware/internalServiceAuth');
const { validateBody, validateQuery } = require('../middleware/validation');

const router = Router();

// Validation schemas
const uploadSchema = z.object({
  title: z.string().min(1).max(255),
  fileName: z.string().min(1).max(255),
  mimeType: z.string(),
  fileSize: z.string().regex(/^\d+$/),
  category: z.string().optional(),
  description: z.string().optional(),
});

const updateSchema = z.object({
  title: z.string().min(1).max(255).optional(),
  description: z.string().optional(),
  category: z.string().optional(),
});

const listQuerySchema = z.object({
  status: z.enum(['uploading', 'processing', 'indexed', 'error']).optional(),
  category: z.string().optional(),
  limit: z.string().regex(/^\d+$/).optional(),
  cursor: z.string().optional(),
});

const setProcessingSchema = z.object({
  documentId: z.string().uuid(),
  organizationId: z.string().uuid().optional(),
});

const setIndexedSchema = z.object({
  documentId: z.string().uuid(),
  organizationId: z.string().uuid().optional(),
  chunkCount: z.string().regex(/^\d+$/).optional(),
});

const setErrorSchema = z.object({
  documentId: z.string().uuid(),
  organizationId: z.string().uuid().optional(),
});

// Internal endpoints are mounted BEFORE the global user-authentication
// middleware. They accept only the shared internal service token; user JWTs
// are not accepted on these routes.
router.post(
  '/processing',
  authenticateInternalService,
  validateBody(setProcessingSchema),
  setProcessingController
);
router.post(
  '/indexed',
  authenticateInternalService,
  validateBody(setIndexedSchema),
  setIndexedController
);
router.post(
  '/error',
  authenticateInternalService,
  validateBody(setErrorSchema),
  setErrorController
);

// User-facing document routes require authentication
router.use(authenticate);

// Upload a document (register metadata + get presigned URL)
router.post('/', validateBody(uploadSchema), uploadController);

// List documents (org-scoped)
router.get('/', validateQuery(listQuerySchema), listController);

// Get document metadata
router.get('/:id', getController);

// Update document metadata
router.patch('/:id', validateBody(updateSchema), updateController);

// Delete document (soft delete + chunk removal, ownership enforced)
router.delete('/:id', requireRole(['owner', 'admin', 'member']), deleteController);

// Get presigned download URL
router.get('/:id/download-url', downloadUrlController);

// Reprocess failed document
router.post('/:id/reprocess', reprocessController);

// User-authenticated ingestion trigger for the browser upload flow.
// Verifies membership, organization scope, and document ownership/role.
router.post('/:id/process', requireMembership(), processDocumentController);

module.exports = router;
