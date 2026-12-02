export const AR_ASSET_STORAGE_BUCKET = 'ar-assets';
export const MAX_AR_ASSET_SIZE_BYTES = 50 * 1024 * 1024;

/**
 * The audit modules the Developer may read (option A, 2026-12-01): their own developer actions,
 * account invitations, and sign-in and access security events. Collection, visitor and other
 * curator modules stay out of the Developer interface (REQ-4.2-08).
 */
export const DEVELOPER_AUDIT_SCOPE = {
  modules: ['developer', 'account-invitations', 'auth'],
} as const;
