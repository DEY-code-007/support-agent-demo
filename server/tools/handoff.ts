import type { Ticket } from '../../shared/types.js';
import type { Customer } from '../data/seed.js';
import type { Session } from '../agent/session.js';
import type { HandoffArgs } from './schemas.js';

const REASON_LABEL: Record<HandoffArgs['reason'], string> = {
  customer_upset: 'Customer is upset',
  out_of_policy: 'Request outside policy',
  verification_failed: 'Verification failed twice',
  unresolved: 'Agent could not resolve',
  customer_requested: 'Customer asked for a person',
};

export function reasonLabel(reason: string): string {
  return REASON_LABEL[reason as HandoffArgs['reason']] ?? reason;
}

/**
 * Builds the inbox ticket. The model (or planner) supplies the narrative fields
 * (summary, intent, sentiment, next step); everything factual — who the customer is,
 * whether they were verified, which actions actually ran — comes from the session's own
 * records, so the summary can't claim an action that never happened.
 */
export function buildHandoffTicket(input: {
  session: Session;
  args: HandoffArgs;
  customer: Customer | null;
  now?: Date;
}): Omit<Ticket, 'id'> {
  const { session, args, customer } = input;
  const now = (input.now ?? new Date()).toISOString();
  const verified = !!customer;
  const highPriority =
    args.sentiment === 'angry' || args.reason === 'customer_upset' || args.reason === 'verification_failed';

  return {
    sessionId: session.id,
    createdAt: now,
    updatedAt: now,
    status: 'open',
    priority: highPriority ? 'high' : 'normal',
    reason: reasonLabel(args.reason),
    customer: verified
      ? { name: customer.name, email: customer.email, verified: true }
      : { name: 'Unverified visitor', email: 'not provided', verified: false },
    intent: args.intent,
    sentiment: args.sentiment,
    summary: args.summary.trim(),
    actionsTaken: session.actions.map((a) => ({ ...a })),
    suggestedNextStep: args.suggestedNextStep.trim(),
    transcript: session.transcript.map((l) => ({ ...l })),
  };
}
