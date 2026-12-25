import { v4 as uuidv4 } from 'uuid';
import { Assignment } from '../models/Assignment.js';
import { EmergencyRequest } from '../models/EmergencyRequest.js';
import { User } from '../models/User.js';
import { AppError, asyncHandler } from '../utils/AppError.js';
import { recordActivity } from '../utils/auditLogger.js';
import { escalateIncident } from '../services/escalationService.js';
import { emitSocketEvent } from '../services/socketService.js';

const RESPONDER_ROLES = ['volunteer', 'police', 'ambulance', 'rescue'];

export const createAssignment = asyncHandler(async (req, res) => {
  const { requestId, volunteerId, assignmentType = 'primary', notes } = req.body;

  const reqDoc = await EmergencyRequest.findOne({ requestId });
  if (!reqDoc) {
    throw new AppError('Emergency request not found.', 404, 'REQUEST_NOT_FOUND');
  }

  if (['completed', 'cancelled', 'rejected'].includes(reqDoc.status)) {
    throw new AppError('Cannot assign a closed or rejected request.', 400, 'INVALID_REQUEST_STATE');
  }

  const responder = await User.findOne({
    _id: volunteerId,
    role: { $in: RESPONDER_ROLES },
    accountStatus: 'active',
    $or: [
      { responderVerificationStatus: 'verified' },
      { volunteerStatus: 'verified' },
    ],
  });

  if (!responder) {
    throw new AppError(
      'Target user must be an active, coordinator-verified responder.',
      400,
      'INVALID_VOLUNTEER'
    );
  }

  const now = new Date();
  const checkInDeadlineAt = new Date(
    now.getTime() + (reqDoc.escalationTimerMinutes || 10) * 60 * 1000
  );

  if (assignmentType === 'primary') {
    // Atomic primary assignment guard prevents concurrent coordinator double-assigns
    const locked = await EmergencyRequest.findOneAndUpdate(
      {
        _id: reqDoc._id,
        primaryResponderId: null,
        status: { $nin: ['completed', 'cancelled', 'rejected'] },
      },
      {
        $set: {
          primaryResponderId: responder._id,
          primaryResponderRole: responder.role,
          status: 'assigned',
          incidentState: 'ASSIGNED',
          deliveryState: 'RECEIVED_BY_RESPONDER',
          responderConnectivityStatus: 'confirmed',
          checkInDeadlineAt,
        },
        $push: {
          acknowledgementHistory: {
            actorId: req.user._id,
            actorName: req.user.name,
            actorRole: req.user.role,
            action: 'acknowledged',
            timestamp: now,
            notes: `Assigned primary ${responder.role}: ${responder.name}`,
          },
        },
      },
      { new: true }
    );

    if (!locked) {
      throw new AppError(
        'This request already has an active primary responder assignment.',
        409,
        'ALREADY_ASSIGNED'
      );
    }
  } else {
    // Add backup responder cleanly without displacing primary
    await EmergencyRequest.updateOne(
      { _id: reqDoc._id },
      {
        $addToSet: { backupResponderIds: responder._id },
        $push: {
          acknowledgementHistory: {
            actorId: req.user._id,
            actorName: req.user.name,
            actorRole: req.user.role,
            action: 'backup_requested',
            timestamp: now,
            notes: `Assigned backup ${responder.role}: ${responder.name}`,
          },
        },
      }
    );
  }

  const assignment = await Assignment.create({
    assignmentId: uuidv4(),
    requestId: reqDoc.requestId,
    requestRef: reqDoc._id,
    volunteerId: responder._id,
    responderRole: responder.role,
    assignmentType,
    coordinatorId: req.user._id,
    assignmentStatus: 'assigned',
    notes: notes || '',
    assignedAt: now,
    checkInDeadlineAt,
  });

  await recordActivity({
    actorId: req.user._id,
    actorRole: req.user.role,
    action: 'REQUEST_ASSIGNED',
    entityType: 'Assignment',
    entityId: assignment.assignmentId,
    metadata: {
      requestId: reqDoc.requestId,
      volunteerId: responder._id.toString(),
      responderRole: responder.role,
      assignmentType,
    },
    ipAddress: req.ip,
  });

  emitSocketEvent(
    'incident:updated',
    {
      requestId: reqDoc.requestId,
      status: 'assigned',
      incidentState: assignmentType === 'primary' ? 'ASSIGNED' : reqDoc.incidentState,
      assignmentType,
      responderName: responder.name,
      responderRole: responder.role,
    },
    {
      userIds: [responder._id.toString(), ...(reqDoc.createdBy ? [reqDoc.createdBy.toString()] : [])],
      roles: ['admin'],
    }
  );

  const populated = await Assignment.findById(assignment._id)
    .populate('requestRef')
    .populate('volunteerId', 'name role department volunteerAvailability serviceArea')
    .populate('coordinatorId', 'name');

  res.status(201).json({
    success: true,
    message: `${assignmentType === 'backup' ? 'Backup' : 'Primary'} responder assigned successfully.`,
    data: { assignment: populated },
  });
});

export const listAssignments = asyncHandler(async (req, res) => {
  const filter = {};
  if (RESPONDER_ROLES.includes(req.user.role)) {
    filter.volunteerId = req.user._id;
  } else if (req.user.role === 'citizen') {
    throw new AppError('Citizens cannot access assignment lists.', 403, 'FORBIDDEN');
  }

  if (req.query.status) {
    filter.assignmentStatus = req.query.status;
  }

  const items = await Assignment.find(filter)
    .populate('requestRef')
    .populate('volunteerId', 'name role department volunteerAvailability serviceArea volunteerStatus responderVerificationStatus')
    .populate('coordinatorId', 'name')
    .sort({ assignedAt: -1 })
    .lean();

  res.status(200).json({
    success: true,
    data: { items },
  });
});

export const updateAssignmentStatus = asyncHandler(async (req, res) => {
  const { assignmentStatus, notes, unableReason } = req.body;
  const assignment = await Assignment.findOne({ assignmentId: req.params.assignmentId });

  if (!assignment) {
    throw new AppError('Assignment not found.', 404, 'ASSIGNMENT_NOT_FOUND');
  }

  const isAssignedResponder = assignment.volunteerId.toString() === req.user._id.toString();
  if (req.user.role !== 'admin' && !isAssignedResponder) {
    throw new AppError('You do not have permission to update this assignment.', 403, 'FORBIDDEN');
  }

  if (RESPONDER_ROLES.includes(req.user.role) && assignmentStatus === 'cancelled') {
    throw new AppError('Only coordinators can cancel assignments.', 403, 'FORBIDDEN');
  }

  const now = new Date();
  assignment.assignmentStatus = assignmentStatus;
  if (notes !== undefined) assignment.notes = notes;
  if (unableReason !== undefined) assignment.unableReason = unableReason;
  assignment.lastCheckInAt = now;

  if (assignmentStatus === 'acknowledged') assignment.acknowledgedAt = now;
  if (assignmentStatus === 'accepted') assignment.acceptedAt = now;
  if (assignmentStatus === 'completed') assignment.completedAt = now;
  await assignment.save();

  const reqDoc = await EmergencyRequest.findById(assignment.requestRef);
  if (reqDoc) {
    if (
      assignment.assignmentType === 'primary' &&
      ['declined', 'unable_to_continue', 'unconfirmed'].includes(assignmentStatus)
    ) {
      await escalateIncident({
        requestId: reqDoc.requestId,
        reason:
          unableReason ||
          notes ||
          `Primary responder reported status: ${assignmentStatus}`,
        actorUser: req.user,
        markConnectivityUnconfirmed: assignmentStatus === 'unconfirmed',
        ipAddress: req.ip,
      });
    } else if (assignmentStatus === 'cancelled' && assignment.assignmentType === 'primary') {
      await escalateIncident({
        requestId: reqDoc.requestId,
        reason: notes || 'Coordinator cancelled primary assignment — escalated for reassignment.',
        actorUser: req.user,
        ipAddress: req.ip,
      });
    } else {
      if (assignmentStatus === 'acknowledged') {
        reqDoc.incidentState = 'ACKNOWLEDGED';
        reqDoc.deliveryState = 'RECEIVED_BY_RESPONDER';
        reqDoc.acknowledgementHistory.push({
          actorId: req.user._id,
          actorName: req.user.name,
          actorRole: req.user.role,
          action: 'acknowledged',
          timestamp: now,
          notes: notes || 'Responder acknowledged receipt.',
        });
      } else if (assignmentStatus === 'accepted') {
        reqDoc.status = 'assigned';
        reqDoc.incidentState = 'ACCEPTED';
        reqDoc.deliveryState = 'RECEIVED_BY_RESPONDER';
        reqDoc.responderConnectivityStatus = 'confirmed';
        reqDoc.acknowledgementHistory.push({
          actorId: req.user._id,
          actorName: req.user.name,
          actorRole: req.user.role,
          action: 'accepted',
          timestamp: now,
          notes: notes || 'Responder accepted assignment (not yet resolved).',
        });
      } else if (assignmentStatus === 'in_progress') {
        reqDoc.status = 'in_progress';
        reqDoc.incidentState = 'IN_PROGRESS';
        reqDoc.acknowledgementHistory.push({
          actorId: req.user._id,
          actorName: req.user.name,
          actorRole: req.user.role,
          action: 'started',
          timestamp: now,
          notes: notes || 'Field assistance in progress.',
        });
      } else if (assignmentStatus === 'completed') {
        reqDoc.status = 'completed';
        reqDoc.incidentState = 'RESOLVED';
        reqDoc.resolvedConfirmedBy = {
          userId: req.user._id,
          role: req.user.role,
          confirmedAt: now,
          notes: notes || 'Completed and confirmed by responder.',
        };
        reqDoc.acknowledgementHistory.push({
          actorId: req.user._id,
          actorName: req.user.name,
          actorRole: req.user.role,
          action: 'resolved_confirmed',
          timestamp: now,
          notes: notes || 'Completion confirmed.',
        });
      }
      await reqDoc.save();

      emitSocketEvent(
        'incident:updated',
        {
          requestId: reqDoc.requestId,
          status: reqDoc.status,
          incidentState: reqDoc.incidentState,
          assignmentStatus,
        },
        {
          userIds: reqDoc.createdBy ? [reqDoc.createdBy.toString()] : [],
          roles: ['admin', 'volunteer', 'police', 'ambulance', 'rescue'],
        }
      );
    }
  }

  await recordActivity({
    actorId: req.user._id,
    actorRole: req.user.role,
    action: 'ASSIGNMENT_STATUS_UPDATED',
    entityType: 'Assignment',
    entityId: assignment.assignmentId,
    metadata: { assignmentStatus, requestId: assignment.requestId },
    ipAddress: req.ip,
  });

  res.status(200).json({
    success: true,
    message: 'Assignment status updated.',
    data: { assignment },
  });
});
