import { AppError } from '../utils/AppError.js';

export const RESPONDER_ROLES = ['volunteer', 'police', 'ambulance', 'rescue'];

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
 * Ensures volunteer or responder actions requiring coordinator verification
 * cannot be invoked by unverified accounts.
 */
export function requireVerifiedResponder(req, res, next) {
  if (!req.user) {
    return next(new AppError('Authentication required.', 401, 'AUTH_REQUIRED'));
  }

  if (req.user.role === 'admin') return next();

  if (RESPONDER_ROLES.includes(req.user.role)) {
    const isVerified =
      req.user.responderVerificationStatus === 'verified' ||
      req.user.volunteerStatus === 'verified';
    if (isVerified) {
      return next();
    }
  }

  return next(
    new AppError(
      'Your responder account must be verified by a coordinator before performing this action.',
      403,
      'VOLUNTEER_NOT_VERIFIED'
    )
  );
}

// Keep alias so existing route imports remain compatible
export const requireVerifiedVolunteer = requireVerifiedResponder;
