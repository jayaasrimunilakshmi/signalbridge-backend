import { v4 as uuidv4 } from 'uuid';
import { Assignment } from '../models/Assignment.js';
import { EmergencyRequest } from '../models/EmergencyRequest.js';
import { User } from '../models/User.js';
import { AppError, asyncHandler } from '../utils/AppError.js';
import { recordActivity } from '../utils/auditLogger.js';

export const createAssignment = asyncHandler(async (req, res) => {
  const { requestId, volunteerId, notes } = req.body;

  const reqDoc = await EmergencyRequest.findOne({ requestId });
  if (!reqDoc) {
    throw new AppError('Emergency request not found.', 404, 'REQUEST_NOT_FOUND');
  }

  if (['completed', 'cancelled', 'rejected'].includes(reqDoc.status)) {
    throw new AppError('Cannot assign a closed or rejected request.', 400, 'INVALID_REQUEST_STATE');
  }

  const volunteer = await User.findOne({
    _id: volunteerId,
    role: 'volunteer',
    accountStatus: 'active',
    volunteerStatus: 'verified',
  });

  if (!volunteer) {
    throw new AppError(
      'Target user must be an active, coordinator-verified volunteer.',
      400,
      'INVALID_VOLUNTEER'
    );
  }

  const activeExisting = await Assignment.findOne({
    requestRef: reqDoc._id,
    assignmentStatus: { $in: ['assigned', 'accepted', 'in_progress'] },
  });
  if (activeExisting) {
    throw new AppError(
      'This request already has an active volunteer assignment.',
      409,
      'ALREADY_ASSIGNED'
    );
  }

  const assignment = await Assignment.create({
    assignmentId: uuidv4(),
    requestId: reqDoc.requestId,
    requestRef: reqDoc._id,
    volunteerId: volunteer._id,
    coordinatorId: req.user._id,
    assignmentStatus: 'assigned',
    notes: notes || '',
    assignedAt: new Date(),
  });

  reqDoc.status = 'assigned';
  await reqDoc.save();

  await recordActivity({
    actorId: req.user._id,
    actorRole: req.user.role,
    action: 'REQUEST_ASSIGNED',
    entityType: 'Assignment',
    entityId: assignment.assignmentId,
    metadata: { requestId: reqDoc.requestId, volunteerId: volunteer._id.toString() },
    ipAddress: req.ip,
  });

  const populated = await Assignment.findById(assignment._id)
    .populate('requestRef')
    .populate('volunteerId', 'name volunteerAvailability serviceArea')
    .populate('coordinatorId', 'name');

  res.status(201).json({
    success: true,
    message: 'Volunteer assigned to request successfully.',
    data: { assignment: populated },
  });
});

export const listAssignments = asyncHandler(async (req, res) => {
  const filter = {};
  if (req.user.role === 'volunteer') {
    filter.volunteerId = req.user._id;
  } else if (req.user.role === 'citizen') {
    throw new AppError('Citizens cannot access assignment lists.', 403, 'FORBIDDEN');
  }

  if (req.query.status) {
    filter.assignmentStatus = req.query.status;
  }

  const items = await Assignment.find(filter)
    .populate('requestRef')
    .populate('volunteerId', 'name volunteerAvailability serviceArea volunteerStatus')
    .populate('coordinatorId', 'name')
    .sort({ assignedAt: -1 })
    .lean();

  res.status(200).json({
    success: true,
    data: { items },
  });
});

export const updateAssignmentStatus = asyncHandler(async (req, res) => {
  const { assignmentStatus, notes } = req.body;
  const assignment = await Assignment.findOne({ assignmentId: req.params.assignmentId });

  if (!assignment) {
    throw new AppError('Assignment not found.', 404, 'ASSIGNMENT_NOT_FOUND');
  }

  const isAssignedVolunteer = assignment.volunteerId.toString() === req.user._id.toString();
  if (req.user.role !== 'admin' && !isAssignedVolunteer) {
    throw new AppError('You do not have permission to update this assignment.', 403, 'FORBIDDEN');
  }

  if (req.user.role === 'volunteer' && assignmentStatus === 'cancelled') {
    throw new AppError('Only coordinators can cancel assignments.', 403, 'FORBIDDEN');
  }

  assignment.assignmentStatus = assignmentStatus;
  if (notes !== undefined) assignment.notes = notes;
  if (assignmentStatus === 'accepted') assignment.acceptedAt = new Date();
  if (assignmentStatus === 'completed') assignment.completedAt = new Date();
  await assignment.save();

  const reqDoc = await EmergencyRequest.findById(assignment.requestRef);
  if (reqDoc) {
    if (assignmentStatus === 'in_progress') reqDoc.status = 'in_progress';
    else if (assignmentStatus === 'completed') reqDoc.status = 'completed';
    else if (assignmentStatus === 'declined' || assignmentStatus === 'cancelled') {
      reqDoc.status = 'verified';
    }
    await reqDoc.save();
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
