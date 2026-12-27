import { ForbiddenException, UnauthorizedException, type ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { DbService } from '../db/db.service';
import { AuthGuard } from './auth.guard';
import { IS_PUBLIC, PERMISSION } from './decorators';
import type { TokensService } from './tokens.service';

function context(headers: Record<string, string>, meta: Record<string, unknown> = {}) {
  const req: Record<string, unknown> = { headers };
  const handler = () => undefined;
  Reflect.defineMetadata(IS_PUBLIC, meta[IS_PUBLIC], handler);
  Reflect.defineMetadata(PERMISSION, meta[PERMISSION], handler);
  const ctx = {
    getHandler: () => handler,
    getClass: () => class {},
    switchToHttp: () => ({ getRequest: () => req }),
  } as unknown as ExecutionContext;
  return { ctx, req };
}

describe('AuthGuard', () => {
  const tokens = { verifyAccess: jest.fn() } as unknown as jest.Mocked<TokensService>;
  const member = jest.fn();
  const db = { tenant: jest.fn((_ctx, fn) => fn({ one: member })) } as unknown as DbService;
  const guard = new AuthGuard(new Reflector(), tokens, db);

  beforeEach(() => {
    jest.clearAllMocks();
    tokens.verifyAccess.mockReturnValue({ sub: 'user-1', org: 'org-1' });
  });

  it('lets public routes through without a token', async () => {
    const { ctx } = context({}, { [IS_PUBLIC]: true });
    await expect(guard.canActivate(ctx)).resolves.toBe(true);
  });

  it('rejects a missing or non-bearer token', async () => {
    await expect(guard.canActivate(context({}).ctx)).rejects.toThrow(UnauthorizedException);
    await expect(guard.canActivate(context({ authorization: 'Basic abc' }).ctx)).rejects.toThrow(UnauthorizedException);
  });

  it('reads the role from the database, not from the token', async () => {
    member.mockResolvedValue({ role: 'viewer', name: 'Vee' });
    const { ctx, req } = context({ authorization: 'Bearer t' }, { [PERMISSION]: 'observation:create' });
    await expect(guard.canActivate(ctx)).rejects.toThrow(ForbiddenException);
    expect(req.auth).toEqual({ userId: 'user-1', orgId: 'org-1', role: 'viewer', name: 'Vee' });
  });

  it('allows a role that holds the permission', async () => {
    member.mockResolvedValue({ role: 'inspector', name: 'Ina' });
    const { ctx } = context({ authorization: 'Bearer t' }, { [PERMISSION]: 'observation:create' });
    await expect(guard.canActivate(ctx)).resolves.toBe(true);
  });

  it('rejects former members', async () => {
    member.mockResolvedValue(undefined);
    await expect(guard.canActivate(context({ authorization: 'Bearer t' }).ctx)).rejects.toThrow(/no longer a member/);
  });
});
