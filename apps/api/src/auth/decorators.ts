import { createParamDecorator, SetMetadata, type ExecutionContext } from '@nestjs/common';
import type { Permission, Role } from '@fieldwatch/shared';
import type { Request } from 'express';

export interface AuthContext {
  userId: string;
  orgId: string;
  role: Role;
  name: string;
}

export interface AuthedRequest extends Request {
  auth?: AuthContext;
}

export const IS_PUBLIC = 'fw:public';
export const PERMISSION = 'fw:permission';

/** Skip authentication for this route. Everything else requires a valid access token. */
export const Public = () => SetMetadata(IS_PUBLIC, true);

/** Require a permission from the shared role matrix. */
export const RequirePermission = (permission: Permission) => SetMetadata(PERMISSION, permission);

export const Auth = createParamDecorator((_data: unknown, ctx: ExecutionContext): AuthContext => {
  const req = ctx.switchToHttp().getRequest<AuthedRequest>();
  if (!req.auth) throw new Error('Auth() used on a public route');
  return req.auth;
});
