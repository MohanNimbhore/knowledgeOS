/**
 * Main API route aggregator.
 */

const Router = require('express').Router;
const healthRouter = require('./health');

const router = Router();

router.use('/health', healthRouter);

// Mount auth, organization, and document routes at /api
const authRouter = require('./auth');
const organizationsRouter = require('./organizations');
const documentsRouter = require('./documents');

router.use('/auth', authRouter);
router.use('/organizations', organizationsRouter);
router.use('/documents', documentsRouter);

module.exports = router;
