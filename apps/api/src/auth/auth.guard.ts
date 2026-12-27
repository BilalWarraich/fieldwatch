import { CanActivate, ExecutionContext, ForbiddenException, Injectable, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { can, type Permission, type Role } from '@fieldwatch/shared';
import { DbService } from '../db/db.service';
import { IS_PUBLIC, PERMISSION, type AuthedRequest } from './decorators';
import { TokensService } from './tokens.service';

/**
 * Global guard: authenticate every non-public route, then authorise it against the
 * shared permission matrix.
 *
 * The role is deliberately NOT trusted from the JWT. It is re-read from memberships on
 * each request, so removing someone or demoting them takes effect immediately rather
 * than when their 15-minute token expires. The lookup is a primary-key hit.
 */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly tokens: TokensService,
    private readonly db: DbService,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const targets = [ctx.getHandler(), ctx.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, targets)) return true;

    const req = ctx.switchToHttp().getRequest<AuthedRequest>();
    const header = req.headers.authorization ?? '';
    const [scheme, token] = header.split(' ');
    if (scheme !== 'Bearer' || !token) throw new UnauthorizedException('Missing bearer token');

    const claims = this.tokens.verifyAccess(token);
    const member = await this.db.tenant({ orgId: claims.org, userId: claims.sub }, (tx) =>
      tx.one<{ role: Role; name: string }>(
        `select m.role, u.name from memberships m join users u on u.id = m.user_id
         where m.org_id = $1 and m.user_id = $2`,
        [claims.org, claims.sub],
      ),
    );
    if (!member) throw new UnauthorizedException('You are no longer a member of this organisation');

    req.auth = { userId: claims.sub, orgId: claims.org, role: member.role, name: member.name };

    const permission = this.reflector.getAllAndOverride<Permission | undefined>(PERMISSION, targets);
    if (permission && !can(member.role, permission)) {
      throw new ForbiddenException(`Your role (${member.role}) cannot do this`);
    }
    return true;
  }
}
