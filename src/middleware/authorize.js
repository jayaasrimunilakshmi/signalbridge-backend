import { AppError } from '../utils/AppError.js';

/**
 * Role-based authorization middleware.
 * Must be placed after `authenticate`.
 */
export function authorize(...allowedRoles) {
  return (req, res, next) => {
    if (!req.user) {
      return next(new AppError('Authentication required.', 401, 'AUTH_REQUIRED'));
    }

    if (!allowedRoles.includes(req.user.role)) {
      return next(
        new AppError('You do not have permission to perform this action.', 403, 'FORBIDDEN')
      );
    }

    return next();
  };
}

/**
 * Ensures volunteer-only actions requiring coordinator verification cannot be invoked by unverified volunteers.
 */
export function requireVerifiedVolunteer(req, res, next) {
  if (!req.user) {
    return next(new AppError('Authentication required.', 401, 'AUTH_REQUIRED'));
  }

  if (req.user.role === 'admin') return next();

  if (req.user.role === 'volunteer' && req.user.volunteerStatus === 'verified') {
    return next();
  }

  return next(
    new AppError(
      'Your volunteer account must be verified by a coordinator before performing this action.',
      403,
      'VOLUNTEER_NOT_VERIFIED'
    )
  );
}
