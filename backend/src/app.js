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
const { csrfProtection, setCsrfToken } = require('./middleware/csrf');

const app = express();

// Trust proxy (for correct IP addresses behind load balancers)
app.set('trust proxy', 1);

// Security headers
app.use(helmet());

const allowedOrigin = env.FRONTEND_URL;

// Build explicit CORS origin allowlist from configuration
function buildAllowedOrigins() {
  const origins = new Set();
  if (allowedOrigin) {
    origins.add(allowedOrigin);
  }
  // Always allow localhost for development
  if (process.env.NODE_ENV !== 'production') {
    origins.add('http://localhost:3000');
    origins.add('http://127.0.0.1:3000');
  }
  return origins;
}

const allowedOrigins = buildAllowedOrigins();

// CORS - credentials enabled for refresh-token cookies.
// Never use wildcard origin with credentials.
app.use(
  cors({
    origin: (origin, callback) => {
      // Allow requests with no origin (e.g., curl, mobile apps)
      if (!origin) {
        return callback(null, true);
      }
      if (allowedOrigins.has(origin)) {
        return callback(null, origin);
      }
      // Reject untrusted origins without permissive headers
      return callback(null, false);
    },
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'X-XSRF-TOKEN', 'X-Request-Id'],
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

// CSRF protection for state-changing API methods
app.use('/api', csrfProtection());

// API routes - mounted once under /api to avoid duplicate route registration
app.use('/api', apiRouter);
app.use('/health', healthRouter);

// 404 handler
app.use((_req, _res, next) => {
  next(new AppError('Route not found', 404, 'NOT_FOUND'));
});

// Centralized error handler
app.use(errorHandler);

module.exports = app;
