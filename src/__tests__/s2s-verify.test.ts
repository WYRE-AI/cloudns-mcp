import { describe, expect, it } from 'vitest';
import { verifyS2sHeader } from '../s2s-verify.js';
import { FAKE_S2S_SECRET, mintS2sHeader } from './helpers.js';

describe('verifyS2sHeader', () => {
  it('accepts a fresh valid header', () => {
    expect(verifyS2sHeader(mintS2sHeader(FAKE_S2S_SECRET), FAKE_S2S_SECRET)).toBe(true);
  });

  it('rejects empty secret, missing header, bad format, wrong secret, and skew', () => {
    expect(verifyS2sHeader(mintS2sHeader(FAKE_S2S_SECRET), '')).toBe(false);
    expect(verifyS2sHeader(undefined, FAKE_S2S_SECRET)).toBe(false);
    expect(verifyS2sHeader('not-a-header', FAKE_S2S_SECRET)).toBe(false);
    expect(verifyS2sHeader(mintS2sHeader('different-secret-abcdefghijklmnopqrstuvwxyz012345'), FAKE_S2S_SECRET)).toBe(false);
    expect(verifyS2sHeader(mintS2sHeader(FAKE_S2S_SECRET, Math.floor(Date.now() / 1000) - 10_000), FAKE_S2S_SECRET)).toBe(false);
  });
});
