import { v4 as uuidv4 } from 'uuid';
import { Resource } from '../models/Resource.js';
import { AppError } from '../utils/AppError.js';
import { recordActivity } from '../utils/auditLogger.js';

export async function createResource(input, user, ipAddress = '') {
  const resource = await Resource.create({
    resourceId: uuidv4(),
    providerId: user._id,
    category: input.category,
    title: input.title,
    quantity: input.quantity,
    unit: input.unit || 'units',
    description: input.description || '',
    approximateLocation: input.approximateLocation,
    coordinates: input.coordinates,
    availabilityStatus: input.availabilityStatus || 'available',
    // Only coordinators can approve resource listings; admin-created resources are immediately approved
    verificationStatus: user.role === 'admin' ? 'approved' : 'pending',
    ...(user.role === 'admin' ? { approvedBy: user._id, approvedAt: new Date() } : {}),
  });

  await recordActivity({
    actorId: user._id,
    actorRole: user.role,
    action: 'RESOURCE_CREATED',
    entityType: 'Resource',
    entityId: resource.resourceId,
    metadata: { category: resource.category, verificationStatus: resource.verificationStatus },
    ipAddress,
  });

  return resource;
}

export async function listResources(query, { publicOnly = false } = {}) {
  const filter = {};
  if (publicOnly) {
    filter.verificationStatus = 'approved';
  } else if (query.verificationStatus) {
    filter.verificationStatus = query.verificationStatus;
  }

  if (query.category) filter.category = query.category;
  if (query.availabilityStatus) filter.availabilityStatus = query.availabilityStatus;
  if (query.search) {
    const escaped = query.search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    filter.$or = [
      { title: { $regex: escaped, $options: 'i' } },
      { approximateLocation: { $regex: escaped, $options: 'i' } },
    ];
  }

  const skip = (query.page - 1) * query.limit;
  const [items, total] = await Promise.all([
    Resource.find(filter)
      .populate('providerId', 'name role volunteerStatus')
      .sort({ updatedAt: -1 })
      .skip(skip)
      .limit(query.limit)
      .lean(),
    Resource.countDocuments(filter),
  ]);

  return {
    items,
    pagination: {
      page: query.page,
      limit: query.limit,
      total,
      totalPages: Math.ceil(total / query.limit) || 1,
    },
  };
}

export async function updateResource(resourceId, updates, user, ipAddress = '') {
  const resource = await Resource.findOne({ resourceId });
  if (!resource) {
    throw new AppError('Resource listing not found.', 404, 'RESOURCE_NOT_FOUND');
  }

  if (user.role !== 'admin' && resource.providerId.toString() !== user._id.toString()) {
    throw new AppError('You do not have permission to edit this resource.', 403, 'FORBIDDEN');
  }

  const allowed = [
    'category',
    'title',
    'quantity',
    'unit',
    'description',
    'approximateLocation',
    'coordinates',
    'availabilityStatus',
  ];
  for (const field of allowed) {
    if (updates[field] !== undefined) {
      resource[field] = updates[field];
    }
  }

  await resource.save();

  await recordActivity({
    actorId: user._id,
    actorRole: user.role,
    action: 'RESOURCE_UPDATED',
    entityType: 'Resource',
    entityId: resource.resourceId,
    ipAddress,
  });

  return resource;
}

export async function verifyResource(resourceId, verificationStatus, adminUser, ipAddress = '') {
  const resource = await Resource.findOne({ resourceId });
  if (!resource) {
    throw new AppError('Resource listing not found.', 404, 'RESOURCE_NOT_FOUND');
  }

  resource.verificationStatus = verificationStatus;
  resource.approvedBy = adminUser._id;
  resource.approvedAt = new Date();
  await resource.save();

  await recordActivity({
    actorId: adminUser._id,
    actorRole: adminUser.role,
    action: 'RESOURCE_VERIFIED',
    entityType: 'Resource',
    entityId: resource.resourceId,
    metadata: { verificationStatus },
    ipAddress,
  });

  return resource;
}
