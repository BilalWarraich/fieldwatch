import {
  Body,
  ConflictException,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpCode,
  Injectable,
  Module,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
} from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import {
  canChangeRole,
  canInviteAs,
  changeRoleSchema,
  inviteSchema,
  ROLE_RANK,
  type CreatedInvite,
  type Invite,
  type InviteInput,
  type Member,
  type Role,
} from '@fieldwatch/shared';
import { Auth, RequirePermission, type AuthContext } from '../auth/decorators';
import { TokensService } from '../auth/tokens.service';
import { audit } from '../common/audit';
import { ZodPipe } from '../common/zod.pipe';
import { config } from '../config';
import { DbService, type Tx } from '../db/db.service';
import { RealtimeGateway } from '../realtime/realtime.gateway';

const INVITE_TTL_DAYS = 7;

@Injectable()
export class MembersService {
  constructor(
    private readonly db: DbService,
    private readonly tokens: TokensService,
    private readonly realtime: RealtimeGateway,
  ) {}

  list(ctx: AuthContext): Promise<Member[]> {
    return this.db.tenant(ctx, (tx) =>
      tx.query<Member>(
        `select m.user_id as "userId", u.name, u.email, m.role, m.created_at as "joinedAt"
         from memberships m join users u on u.id = m.user_id
         where m.org_id = app_org_id()
         order by array_position(array['owner','admin','inspector','viewer']::member_role[], m.role), u.name`,
      ),
    );
  }

  changeRole(ctx: AuthContext, userId: string, role: Role): Promise<Member> {
    return this.db.tenant(ctx, async (tx) => {
      const target = await this.member(tx, userId);
      if (!canChangeRole(ctx.role, target.role, role)) throw new ForbiddenException('You cannot give that role to this person');
      if (target.role === 'owner' && role !== 'owner') await this.assertNotLastOwner(tx);
      await tx.query('update memberships set role = $2 where org_id = app_org_id() and user_id = $1', [userId, role]);
      await audit(tx, ctx, 'member.role_changed', 'user', userId, { from: target.role, to: role });
      return { ...target, role };
    });
  }

  remove(ctx: AuthContext, userId: string): Promise<void> {
    return this.db.tenant(ctx, async (tx) => {
      const target = await this.member(tx, userId);
      const self = userId === ctx.userId;
      if (!self && !(ctx.role === 'owner' || ROLE_RANK[target.role] < ROLE_RANK[ctx.role])) {
        throw new ForbiddenException('You cannot remove this person');
      }
      if (target.role === 'owner') await this.assertNotLastOwner(tx);
      // Their open corrective actions go back to the unassigned queue (ON DELETE SET NULL).
      await tx.query('delete from memberships where org_id = app_org_id() and user_id = $1', [userId]);
      await audit(tx, ctx, 'member.removed', 'user', userId, { role: target.role, email: target.email });
      tx.afterCommit(() => this.realtime.disconnectMember(ctx.orgId, userId));
    });
  }

  invites(ctx: AuthContext): Promise<Invite[]> {
    return this.db.tenant(ctx, async (tx) => {
      const rows = await tx.query<{ id: string; email: string; role: Role; expires_at: Date; created_at: Date; invited_by: string; inviter: string }>(
        `select i.id, i.email, i.role, i.expires_at, i.created_at, i.invited_by, u.name as inviter
         from invites i join users u on u.id = i.invited_by
         where i.accepted_at is null and i.revoked_at is null and i.expires_at > now()
         order by i.created_at desc`,
      );
      return rows.map((r) => ({
        id: r.id,
        email: r.email,
        role: r.role,
        expiresAt: r.expires_at.toISOString(),
        createdAt: r.created_at.toISOString(),
        invitedBy: { id: r.invited_by, name: r.inviter },
      }));
    });
  }

  invite(ctx: AuthContext, input: InviteInput): Promise<CreatedInvite> {
    if (!canInviteAs(ctx.role, input.role)) throw new ForbiddenException(`You cannot invite someone as ${input.role}`);
    return this.db.tenant(ctx, async (tx) => {
      const already = await tx.one(
        `select 1 from memberships m join users u on u.id = m.user_id where m.org_id = app_org_id() and u.email = $1`,
        [input.email],
      );
      if (already) throw new ConflictException('That person is already a member');
      // Re-inviting replaces any pending invite for the same email.
      await tx.query(`update invites set revoked_at = now() where email = $1 and accepted_at is null and revoked_at is null`, [input.email]);
      const token = randomBytes(24).toString('base64url');
      const row = await tx.one<{ id: string; expires_at: Date; created_at: Date }>(
        `insert into invites (org_id, email, role, token_hash, invited_by, expires_at)
         values ($1, $2, $3, $4, $5, now() + make_interval(days => $6)) returning id, expires_at, created_at`,
        [ctx.orgId, input.email, input.role, this.tokens.hash(token), ctx.userId, INVITE_TTL_DAYS],
      );
      await audit(tx, ctx, 'member.invited', 'invite', row!.id, { email: input.email, role: input.role });
      return {
        id: row!.id,
        email: input.email,
        role: input.role,
        expiresAt: row!.expires_at.toISOString(),
        createdAt: row!.created_at.toISOString(),
        invitedBy: { id: ctx.userId, name: ctx.name },
        acceptUrl: `${config().WEB_ORIGIN}/invite/${token}`,
      };
    });
  }

  revokeInvite(ctx: AuthContext, id: string): Promise<void> {
    return this.db.tenant(ctx, async (tx) => {
      const rows = await tx.query('update invites set revoked_at = now() where id = $1 and accepted_at is null and revoked_at is null returning id', [id]);
      if (!rows.length) throw new NotFoundException('Invite not found');
      await audit(tx, ctx, 'invite.revoked', 'invite', id);
    });
  }

  private async member(tx: Tx, userId: string): Promise<Member> {
    const m = await tx.one<Member>(
      `select m.user_id as "userId", u.name, u.email, m.role, m.created_at as "joinedAt"
       from memberships m join users u on u.id = m.user_id where m.org_id = app_org_id() and m.user_id = $1`,
      [userId],
    );
    if (!m) throw new NotFoundException('Member not found');
    return m;
  }

  private async assertNotLastOwner(tx: Tx): Promise<void> {
    // Lock the owner rows so two concurrent demotions can't both pass this check.
    const owners = await tx.query(`select user_id from memberships where org_id = app_org_id() and role = 'owner' for update`);
    if (owners.length <= 1) throw new ConflictException('An organisation needs at least one owner');
  }
}

@Controller()
export class MembersController {
  constructor(private readonly members: MembersService) {}

  @Get('members')
  @RequirePermission('member:read')
  list(@Auth() auth: AuthContext) {
    return this.members.list(auth);
  }

  @Patch('members/:userId')
  @RequirePermission('member:manage')
  changeRole(@Auth() auth: AuthContext, @Param('userId', new ParseUUIDPipe()) userId: string, @Body(new ZodPipe(changeRoleSchema)) body: { role: Role }) {
    return this.members.changeRole(auth, userId, body.role);
  }

  /** Managers remove others; anyone can leave (remove themselves). */
  @Delete('members/:userId')
  @HttpCode(204)
  remove(@Auth() auth: AuthContext, @Param('userId', new ParseUUIDPipe()) userId: string) {
    if (userId !== auth.userId && auth.role !== 'owner' && auth.role !== 'admin') throw new ForbiddenException();
    return this.members.remove(auth, userId);
  }

  @Get('invites')
  @RequirePermission('member:manage')
  invites(@Auth() auth: AuthContext) {
    return this.members.invites(auth);
  }

  @Post('invites')
  @RequirePermission('member:manage')
  invite(@Auth() auth: AuthContext, @Body(new ZodPipe(inviteSchema)) body: InviteInput) {
    return this.members.invite(auth, body);
  }

  @Delete('invites/:id')
  @HttpCode(204)
  @RequirePermission('member:manage')
  revoke(@Auth() auth: AuthContext, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.members.revokeInvite(auth, id);
  }
}

@Module({ controllers: [MembersController], providers: [MembersService] })
export class MembersModule {}
