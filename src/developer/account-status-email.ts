import type { OutgoingEmail } from '../mail/mail.service';
import { escapeHtml } from '../mail/visitor-email';

export const SEND_ACCOUNT_STATUS_EMAIL_ACTION = 'SEND_ACCOUNT_STATUS_EMAIL';

export type AccountStatusChange = 'DEACTIVATED' | 'REACTIVATED';

const SUMMARY: Record<AccountStatusChange, string> = {
  DEACTIVATED:
    'Your BioSphere account has been deactivated. You can no longer sign in to the BioSphere Inventory System.',
  REACTIVATED:
    'Your BioSphere account has been reactivated. You can sign in to the BioSphere Inventory System again.',
};

const CLOSING: Record<AccountStatusChange, string> = {
  DEACTIVATED:
    'If you believe this is a mistake, please contact the Department.',
  REACTIVATED:
    'If you no longer remember your password, use "Forgot password?" on the sign-in page.',
};

/**
 * Tells a curator their account was deactivated or reactivated, quoting the
 * formal authorization the Developer recorded with the change. The
 * authorization is free text, so it is escaped in the HTML body.
 */
export function buildAccountStatusEmail(params: {
  to: string;
  fullName: string;
  change: AccountStatusChange;
  authorization: string;
}): OutgoingEmail {
  const { to, fullName, change, authorization } = params;
  const subject =
    change === 'DEACTIVATED'
      ? 'Your BioSphere account has been deactivated'
      : 'Your BioSphere account has been reactivated';

  const text = [
    `Hello ${fullName},`,
    SUMMARY[change],
    `Formal authorization:\n${authorization}`,
    CLOSING[change],
    'USC Biological Museum',
  ].join('\n\n');

  const html = `<!doctype html>
<html><body style="margin:0;padding:24px;background:#f4f6f3;font-family:Arial,Helvetica,sans-serif;color:#1f2a24">
<div style="max-width:560px;margin:0 auto;background:#ffffff;border-radius:12px;padding:28px">
<p style="margin:0 0 16px;font-size:13px;letter-spacing:.08em;text-transform:uppercase;color:#2f6b4f;font-weight:bold">USC Biological Museum</p>
<p style="margin:0 0 16px">Hello ${escapeHtml(fullName)},</p>
<p style="margin:0 0 16px;line-height:1.5">${escapeHtml(SUMMARY[change])}</p>
<div style="margin:0 0 16px;padding:12px 16px;background:#eef5f0;border-left:3px solid #2f6b4f;border-radius:4px"><p style="margin:0 0 6px;font-size:12px;color:#5b6b62">Formal authorization</p><p style="margin:0;white-space:pre-line;line-height:1.5">${escapeHtml(authorization)}</p></div>
<p style="margin:0;font-size:14px;line-height:1.5">${escapeHtml(CLOSING[change])}</p>
</div></body></html>`;

  return { to, toName: fullName, subject, text, html };
}
