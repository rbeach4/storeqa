// Single source of truth for all brand identifiers.
// To rename the product: change the values here and in infra/cdk.json context.
export const BRAND = {
  name: 'LaunchQA',
  slug: 'launchqa',
  prefix: 'lqa',
} as const;

export type Brand = typeof BRAND;

// Query-param key injected by tester invite links: ?lqa=1
export const QP_ACTIVATE = BRAND.prefix satisfies string;

// Query-param key for the one-time invite token: ?lqa_token=...
export const QP_TOKEN = `${BRAND.prefix}_token` as const;
