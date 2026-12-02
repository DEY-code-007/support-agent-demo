import { z } from 'zod';

// Tool parameter schemas. They are used twice: by the OpenAI Agents SDK (to build the
// function-tool JSON schema the model sees) and by the demo planner path (to validate
// the planner's arguments the same way). Optional fields are `.nullable()` because the
// SDK uses strict JSON schemas, where every property must be present.

export const searchKnowledgeArgs = z.object({
  query: z.string().min(2).describe('What the customer is asking about, in a few words.'),
});

export const lookupOrderArgs = z.object({
  orderNumber: z.string().min(3).describe('Order number without the leading #, e.g. "1042".'),
  email: z.string().min(3).describe('Email address the customer says the order was placed with.'),
});

export const trackShipmentArgs = z.object({
  orderNumber: z.string().min(3).describe('An order number already verified with lookup_order in this conversation.'),
});

export const updateSubscriptionArgs = z.object({
  action: z.enum(['skip_next', 'pause', 'change_frequency']),
  frequencyWeeks: z
    .number()
    .int()
    .nullable()
    .describe('New interval in weeks (1, 2, 4 or 6). Only for change_frequency, otherwise null.'),
  pauseWeeks: z.number().int().nullable().describe('How many weeks to pause (1-12). Only for pause, otherwise null.'),
});

export const startReturnArgs = z.object({
  orderNumber: z.string().min(3),
  sku: z.string().describe('SKU of the line item being returned, taken from lookup_order.'),
  reason: z.string().min(3).describe("The customer's reason in a short phrase."),
  condition: z.enum(['damaged', 'unopened', 'changed_mind']),
});

export const handoffArgs = z.object({
  reason: z.enum(['customer_upset', 'out_of_policy', 'verification_failed', 'unresolved', 'customer_requested']),
  summary: z.string().min(10).describe('2-3 sentence summary for the human agent: the problem, what is known, what the customer wants.'),
  intent: z.enum(['order_status', 'subscription_change', 'return_request', 'refund_request', 'faq', 'human_request', 'unknown']),
  sentiment: z.enum(['positive', 'neutral', 'frustrated', 'angry']),
  suggestedNextStep: z.string().min(5).describe('One concrete next step for the human agent.'),
});

export type SearchKnowledgeArgs = z.infer<typeof searchKnowledgeArgs>;
export type LookupOrderArgs = z.infer<typeof lookupOrderArgs>;
export type TrackShipmentArgs = z.infer<typeof trackShipmentArgs>;
export type UpdateSubscriptionArgs = z.infer<typeof updateSubscriptionArgs>;
export type StartReturnArgs = z.infer<typeof startReturnArgs>;
export type HandoffArgs = z.infer<typeof handoffArgs>;

export const toolSchemas = {
  search_knowledge: searchKnowledgeArgs,
  lookup_order: lookupOrderArgs,
  track_shipment: trackShipmentArgs,
  update_subscription: updateSubscriptionArgs,
  start_return: startReturnArgs,
  handoff_to_human: handoffArgs,
} as const;

export const toolDescriptions = {
  search_knowledge: 'Search the store help center (shipping, returns, subscriptions, grind options, freshness). Use before answering any policy question.',
  lookup_order:
    'Look up an order. Requires BOTH the order number and the email it was placed with; the email must match or nothing is returned. A successful lookup verifies the customer for this conversation.',
  track_shipment: 'Get carrier tracking for an order that was already verified with lookup_order.',
  update_subscription:
    "SECURE ACTION. Skip the next delivery, pause, or change the frequency of the verified customer's subscription. The customer must confirm it on a confirm card before it runs.",
  start_return:
    'SECURE ACTION. Start a return for one line item of a verified order. Checks the return window. The customer must confirm it on a confirm card before it runs.',
  handoff_to_human:
    'Create a ticket for a human teammate with a structured summary. Use when the customer is angry or asks for a person, when the request is outside policy, or after 2 failed attempts.',
} as const;
