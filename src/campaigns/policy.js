export const CAMPAIGN_PLATFORMS = Object.freeze(['telegram','discord','x','reddit','other']);
const ADMIN_ROLES = new Set(['owner','admin']);
export function canSubmitCampaign(status, permissionStatus, verifiedAt) {
  return status === 'draft'
    && ['bot_admin','partner_authorized'].includes(permissionStatus)
    && Boolean(verifiedAt);
}
export function canEditCampaign(role, creatorId, userId, status) {
  return ['draft','rejected'].includes(status)
    && (creatorId === userId || ADMIN_ROLES.has(role));
}
export function canReviewCampaign(role, creatorId, reviewerId, status) {
  return ADMIN_ROLES.has(role) && status === 'pending_approval' && creatorId !== reviewerId;
}
