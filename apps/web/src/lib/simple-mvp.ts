/**
 * TES simple MVP surface. Features outside the MVP (photographer publishes,
 * surfers find by beach + date, report and moderator hide) stay in the code
 * but are not rendered. Rankings, sessions and identity claims are already
 * retired routes; shakas are hidden here. Flip a flag only as a product
 * decision.
 */
export const SIMPLE_MVP_FEATURES = {
  shakas: false,
} as const;
