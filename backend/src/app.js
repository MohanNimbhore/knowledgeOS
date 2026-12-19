const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const cookieParser = require('cookie-parser');
const { env } = require('./config/env');
const { errorHandler, AppError } = require('./middleware/errorHandler');
const { requestIdMiddleware } = require('./middleware/requestId');
const apiRouter = require('./routes/index');
const healthRouter = require('./routes/health');
const { logger } = require('./lib/logger');

const app = express();

// Trust proxy (for correct IP addresses behind load balancers)
app.set('trust proxy', 1);

// Security headers
app.use(helmet());

const allowedOrigin = env.FRONTEND_URL;

// CORS - credentials enabled for refresh-token cookies
app.use(
  cors({
    origin: (origin, callback) => {
      callback(null, origin && origin === allowedOrigin ? origin : false);
    },
    credentials: true,
  })
);

// Body parsing
app.use(express.json({ limit: '25mb' }));
app.use(express.urlencoded({ extended: true }));
app.use(cookieParser());

// Request ID
app.use(requestIdMiddleware);

// Request logging
app.use((req, _res, next) => {
  const requestId = req.requestId;
  logger.info(`${req.method} ${req.path}`, { requestId, ip: req.ip });
  next();
});

// API routes
app.use('/api', apiRouter);
app.use('/api/v1', apiRouter);
app.use('/health', healthRouter);

// 404 handler
app.use((_req, _res, next) => {
  next(new AppError('Route not found', 404, 'NOT_FOUND'));
});

// Centralized error handler
app.use(errorHandler);

module.exports = app;
