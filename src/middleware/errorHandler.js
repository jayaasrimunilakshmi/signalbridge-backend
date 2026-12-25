import { AppError } from '../utils/AppError.js';

export function notFoundHandler(req, res, next) {
  next(new AppError(`Route ${req.method} ${req.originalUrl} not found.`, 404, 'NOT_FOUND'));
}

export function errorHandler(err, req, res, _next) {
  let statusCode = err.statusCode || 500;
  let code = err.code || 'INTERNAL_ERROR';
  let message = err.message || 'An unexpected error occurred.';
  let details = err.details || null;

  // Mongoose duplicate key error
  if (err?.code === 11000) {
    statusCode = 409;
    code = 'DUPLICATE_RESOURCE';
    message = 'A record with this unique identifier already exists.';
  }

  // Mongoose validation error
  if (err?.name === 'ValidationError') {
    statusCode = 400;
    code = 'VALIDATION_ERROR';
    message = 'Invalid data provided.';
    details = Object.values(err.errors || {}).map((e) => ({
      path: e.path,
      message: e.message,
    }));
  }

  // Mongoose cast error (invalid ObjectId)
  if (err?.name === 'CastError') {
    statusCode = 400;
    code = 'INVALID_IDENTIFIER';
    message = 'Invalid resource identifier.';
  }

  // CORS error
  if (err?.message?.includes('not allowed by CORS policy')) {
    statusCode = 403;
    code = 'CORS_FORBIDDEN';
  }

  if (statusCode >= 500 && process.env.NODE_ENV !== 'test') {
    console.error('[ErrorHandler]', err);
  }

  if (statusCode >= 500 && process.env.NODE_ENV === 'production') {
    message = 'An internal server error occurred.';
    details = null;
  }

  res.status(statusCode).json({
    success: false,
    code,
    message,
    ...(details ? { details } : {}),
  });
}
