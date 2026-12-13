import { PRODUCT_NAME } from '@kanjo/core';

export { PRODUCT_NAME, ASSISTANT_NAME, ASSISTANT_SHORT } from '@kanjo/core';

/** The product's name as plain ASCII for file names ("Kanjō" → "kanjo"). */
export const PRODUCT_SLUG = PRODUCT_NAME.normalize('NFD')
  .replace(/[\u0300-\u036f]/g, '')
  .toLowerCase()
  .replace(/[^a-z0-9]+/g, '-')
  .replace(/^-+|-+$/g, '');

/**
 * How an owner reaches us: only the team that runs the product can lift a pause or reset an owner's PIN. The contact
 * (an email or a phone number) comes from NEXT_PUBLIC_KANJO_SUPPORT_CONTACT, read at build time; without it the line
 * still names who to contact. No full stop, so it can sit inside a sentence.
 */
const SUPPORT_CONTACT = process.env.NEXT_PUBLIC_KANJO_SUPPORT_CONTACT?.trim();
export const SUPPORT_LINE = `contact ${PRODUCT_NAME} support${SUPPORT_CONTACT ? ` at ${SUPPORT_CONTACT}` : ''}`;
/** "Owners: contact Kanjō support (at …)." For dead ends where staff ask the owner and the owner asks us. */
export const OWNERS_SUPPORT = `Owners: ${SUPPORT_LINE}.`;

/** Shown when a request never reached the server. */
export const UNREACHABLE = `Could not reach ${PRODUCT_NAME}. Check the connection and try again.`;
