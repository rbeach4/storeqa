import { describe, expect, it } from 'vitest';
import { BRAND, QP_ACTIVATE, QP_TOKEN } from './brand';

describe('BRAND', () => {
  it('has the expected slug and prefix', () => {
    expect(BRAND.slug).toBe('launchqa');
    expect(BRAND.prefix).toBe('lqa');
    expect(BRAND.name).toBe('LaunchQA');
  });

  it('derives query param keys from prefix', () => {
    expect(QP_ACTIVATE).toBe('lqa');
    expect(QP_TOKEN).toBe('lqa_token');
  });
});
