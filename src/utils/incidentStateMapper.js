/**
 * Bidirectional mapping between legacy lowercase request status strings and
 * canonical SignalBridge operational incident states so all clients, metrics,
 * and security rules stay consistent without breaking existing queries.
 */

export const INCIDENT_STATES = [
  'NEW',
  'PENDING',
  'NOTIFIED',
  'ACKNOWLEDGED',
  'ACCEPTED',
  'ASSIGNED',
  'IN_PROGRESS',
  'ESCALATED',
  'RESOLVED',
  'CANCELLED',
  'UNVERIFIED',
];

export const LEGACY_STATUSES = [
  'pending',
  'verified',
  'assigned',
  'in_progress',
  'completed',
  'cancelled',
  'rejected',
];

export const DELIVERY_STATES = [
  'SAVED_LOCALLY',
  'WAITING_FOR_CONNECTION',
  'RELAY_AVAILABLE',
  'RELAYED_TO_DEVICE',
  'SYNCED_TO_SERVER',
  'RECEIVED_BY_RESPONDER',
];

export function mapLegacyToIncidentState(status, { hasNotifications = false, trustLevel = 'authenticated_user' } = {}) {
  switch (status) {
    case 'pending':
      if (trustLevel !== 'authenticated_user') return 'UNVERIFIED';
      return hasNotifications ? 'NOTIFIED' : 'PENDING';
    case 'verified':
      return hasNotifications ? 'NOTIFIED' : 'PENDING';
    case 'assigned':
      return 'ASSIGNED';
    case 'in_progress':
      return 'IN_PROGRESS';
    case 'completed':
      return 'RESOLVED';
    case 'cancelled':
      return 'CANCELLED';
    case 'rejected':
      return 'CANCELLED';
    default:
      return 'PENDING';
  }
}

export function mapIncidentStateToLegacyStatus(incidentState) {
  switch (incidentState) {
    case 'NEW':
    case 'PENDING':
    case 'UNVERIFIED':
      return 'pending';
    case 'NOTIFIED':
    case 'ACKNOWLEDGED':
    case 'ESCALATED':
      return 'verified';
    case 'ACCEPTED':
    case 'ASSIGNED':
      return 'assigned';
    case 'IN_PROGRESS':
      return 'in_progress';
    case 'RESOLVED':
      return 'completed';
    case 'CANCELLED':
      return 'cancelled';
    default:
      return 'pending';
  }
}
