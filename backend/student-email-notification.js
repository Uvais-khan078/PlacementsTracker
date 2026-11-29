'use strict';

const EMAIL_BATCH_SIZE = 100;

function createStudentEmailNotificationService({ messaging, sdk, enabled = process.env.STUDENT_EMAIL_NOTIFICATIONS_ENABLED === 'true', frontendOrigin = process.env.FRONTEND_ORIGIN || '' }) {
  if (!messaging || !sdk) throw new TypeError('Appwrite Messaging dependencies are required.');

  async function getReadiness() {
    if (enabled !== true) return { status: 'FEATURE_DISABLED' };
    try {
      const { providers = [] } = await messaging.listProviders({});
      const emailProvider = providers.find((provider) => provider.enabled === true && String(provider.type || '').toLowerCase() === 'email');
      if (!emailProvider) return { status: 'PROVIDER_MISSING' };
      const senderEmail = String(emailProvider.options?.fromEmail || '').trim();
      if (!/^\S+@\S+\.\S+$/.test(senderEmail)) return { status: 'SENDER_NOT_CONFIGURED' };
      return { status: 'PROVIDER_ENABLED' };
    } catch {
      return { status: 'UNAVAILABLE' };
    }
  }

  async function sendOpportunityPublished({ opportunity, publication, recipients }) {
    if (enabled !== true) return { status: 'NOT_CONFIGURED', queued: 0 };
    const emailRecipients = [...new Set(recipients.map((recipient) => String(recipient.university_email || '').trim().toLowerCase()).filter((email) => /^\S+@\S+\.\S+$/.test(email)))];
    if (!emailRecipients.length) return { status: 'NO_RECIPIENTS', queued: 0 };
    const readiness = await getReadiness();
    if (readiness.status === 'PROVIDER_MISSING' || readiness.status === 'FEATURE_DISABLED') return { status: 'NOT_CONFIGURED', queued: 0 };
    if (readiness.status === 'SENDER_NOT_CONFIGURED') return { status: 'CONFIGURATION_REQUIRED', queued: 0 };
    if (readiness.status !== 'PROVIDER_ENABLED') return { status: 'FAILED', queued: 0 };

    const origin = String(frontendOrigin).split(',')[0].trim().replace(/\/$/, '');
    const opportunityUrl = `${origin}/student/opportunities/${encodeURIComponent(opportunity.$id)}`;
    const subject = `New placement opportunity: ${opportunity.role_title || opportunity.title}`.slice(0, 255);
    const deadline = opportunity.application_deadline ? new Date(opportunity.application_deadline).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }) : 'See student portal';
    const content = [
      `A new placement opportunity is available for eligible students: ${opportunity.role_title || opportunity.title}`,
      `Organization: ${opportunity.company_name || 'See student portal'}`,
      `Application deadline: ${deadline}`,
      `View details and apply: ${opportunityUrl}`,
      '',
      'This notice was sent by the UKTech T&P Placement Portal.',
    ].join('\n');

    let queued = 0;
    for (let offset = 0; offset < emailRecipients.length; offset += EMAIL_BATCH_SIZE) {
      const emails = emailRecipients.slice(offset, offset + EMAIL_BATCH_SIZE);
      await messaging.createEmail({
        messageId: sdk.ID.unique(),
        subject,
        content,
        emails,
        html: false,
        draft: false,
      });
      queued += emails.length;
    }
    return { status: 'QUEUED', queued, publicationId: publication.$id };
  }

  return { getReadiness, sendOpportunityPublished };
}

module.exports = { EMAIL_BATCH_SIZE, createStudentEmailNotificationService };
