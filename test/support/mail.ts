import type { Email } from '../../src/email/send';

export const sentEmails: Email[] = [];

export async function sendEmail(email: Email): Promise<void> {
  sentEmails.push(email);
}
