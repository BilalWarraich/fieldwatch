import { UnauthorizedException } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import jwt from 'jsonwebtoken';
import { resetConfigForTests } from '../config';
import type { DbService } from '../db/db.service';
import { TokensService } from './tokens.service';

describe('TokensService (access tokens)', () => {
  const secret = randomBytes(32).toString('hex');
  let tokens: TokensService;

  beforeAll(() => {
    process.env.DATABASE_URL = 'postgres://unused';
    process.env.JWT_ACCESS_SECRET = secret;
    process.env.JWT_REFRESH_SECRET = randomBytes(32).toString('hex');
    resetConfigForTests();
    tokens = new TokensService({} as DbService);
  });

  it('round-trips claims', () => {
    const { token, expiresIn } = tokens.signAccess({ sub: 'u1', org: 'o1' });
    expect(expiresIn).toBe(900);
    expect(tokens.verifyAccess(token)).toEqual({ sub: 'u1', org: 'o1' });
  });

  it('rejects tokens signed with another key or algorithm', () => {
    const forged = jwt.sign({ sub: 'u1', org: 'o1' }, randomBytes(32).toString('hex'), { issuer: 'fieldwatch', audience: 'fieldwatch-web' });
    expect(() => tokens.verifyAccess(forged)).toThrow(UnauthorizedException);
    const none = jwt.sign({ sub: 'u1', org: 'o1' }, '', { algorithm: 'none', issuer: 'fieldwatch', audience: 'fieldwatch-web' });
    expect(() => tokens.verifyAccess(none)).toThrow(UnauthorizedException);
  });

  it('rejects expired tokens and wrong audiences', () => {
    const expired = jwt.sign({ sub: 'u1', org: 'o1', exp: Math.floor(Date.now() / 1000) - 10 }, secret, { issuer: 'fieldwatch', audience: 'fieldwatch-web' });
    expect(() => tokens.verifyAccess(expired)).toThrow(UnauthorizedException);
    const otherAud = jwt.sign({ sub: 'u1', org: 'o1' }, secret, { issuer: 'fieldwatch', audience: 'someone-else' });
    expect(() => tokens.verifyAccess(otherAud)).toThrow(UnauthorizedException);
  });

  it('reports when an access token expires', () => {
    const { token } = tokens.signAccess({ sub: 'u1', org: 'o1' });
    const { expiresAt } = tokens.verifyAccessWithExpiry(token);
    expect(expiresAt - Date.now()).toBeGreaterThan(890_000);
    expect(expiresAt - Date.now()).toBeLessThanOrEqual(900_000);
  });

  it('hashes refresh tokens with a keyed HMAC', () => {
    expect(tokens.hash('abc')).toMatch(/^[0-9a-f]{64}$/);
    expect(tokens.hash('abc')).not.toBe(tokens.hash('abd'));
  });
});
