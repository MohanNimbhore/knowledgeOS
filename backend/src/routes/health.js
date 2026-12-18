const { query } = require('../config/db');

const router = require('express').Router();

router.get('/', async (_req, res) => {
  try {
    // Verify database connectivity
    await query('SELECT 1');
    res.json({
      status: 'ok',
      service: 'knowledgeos-api',
      timestamp: new Date().toISOString(),
      database: 'connected',
    });
  } catch (err) {
    res.status(503).json({
      status: 'error',
      service: 'knowledgeos-api',
      timestamp: new Date().toISOString(),
      database: 'disconnected',
    });
  }
});

module.exports = router;
