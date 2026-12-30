import { ConflictException, ForbiddenException, GoneException, Injectable, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import * as argon2 from 'argon2';
import type { AcceptInviteInput, LoginInput, OrgSummary, Role, Session, SignupInput } from '@fieldwatch/shared';
import { audit } from '../common/audit';
import { slugify } from '../common/slug';
import { DbService } from '../db/db.service';
import { authEvents } from '../metrics/metrics';
import { TokensService } from './tokens.service';

export interface IssuedSession {
  session: Session;
  refreshToken: string;
}

export const ARGON_OPTS: argon2.Options = { type: argon2.argon2id, memoryCost: 19456, timeCost: 2, parallelism: 1 };

@Injectable()
export class AuthService {
  /** Verified against when the email is unknown, so response time doesn't reveal which emails exist. */
  private readonly dummyHash = argon2.hash('not-a-real-password', ARGON_OPTS);

  constructor(
    private readonly db: DbService,
    private readonly tokens: TokensService,
  ) {}

  async signup(input: SignupInput): Promise<IssuedSession> {
    const passwordHash = await argon2.hash(input.password, ARGON_OPTS);
    const orgId = randomUUID();
    const userId = randomUUID();
    await this.db.tenant({ orgId, userId }, async (tx) => {
      const taken = await tx.one('select 1 from users where email = $1', [input.email]);
      if (taken) throw new ConflictException('An account with that email already exists. Sign in instead.');
      await tx.query('insert into users (id, email, name, password_hash) values ($1, $2, $3, $4)', [
        userId,
        input.email,
        input.name,
        passwordHash,
      ]);
      await tx.query('insert into orgs (id, name, slug) values ($1, $2, $3)', [orgId, input.orgName, slugify(input.orgName)]);
      await tx.query(`insert into memberships (org_id, user_id, role) values ($1, $2, 'owner')`, [orgId, userId]);
      await audit(tx, { orgId, userId }, 'org.created', 'org', orgId, { name: input.orgName });
    });
    authEvents.inc({ event: 'signup' });
    return this.issue(userId, orgId);
  }

  async login(input: LoginInput): Promise<IssuedSession> {
    const user = await this.db.global((tx) =>
      tx.one<{ id: string; password_hash: string }>('select id, password_hash from users where email = $1', [input.email]),
    );
    const ok = await argon2.verify(user?.password_hash ?? (await this.dummyHash), input.password);
    if (!user || !ok) {
      authEvents.inc({ event: 'login_failed' });
      throw new UnauthorizedException('Email or password is incorrect');
    }
    const orgs = await this.orgsFor(user.id);
    const org = input.orgId ? orgs.find((o) => o.id === input.orgId) : orgs[0];
    if (!org) throw new ForbiddenException('You do not belong to any organisation yet');
    authEvents.inc({ event: 'login' });
    return this.issue(user.id, org.id, orgs);
  }

  /** Rotate the refresh token, optionally moving the session to another of the user's orgs. */
  async refresh(rawRefresh: string, orgId?: string): Promise<IssuedSession> {
    if (orgId) {
      // Check membership before rotating, so a bad switch request doesn't burn the token.
      const current = await this.db.global((tx) =>
        tx.one<{ user_id: string }>('select user_id from refresh_tokens where token_hash = $1', [this.tokens.hash(rawRefresh)]),
      );
      if (!current) throw new UnauthorizedException('Session expired');
      const orgs = await this.orgsFor(current.user_id);
      if (!orgs.some((o) => o.id === orgId)) throw new ForbiddenException('You are not a member of that organisation');
    }
    const rotated = await this.tokens.rotate(rawRefresh, orgId);
    const orgs = await this.orgsFor(rotated.userId);
    const org = orgs.find((o) => o.id === rotated.orgId) ?? orgs[0];
    if (!org) throw new ForbiddenException('You do not belong to any organisation');
    const session = await this.buildSession(rotated.userId, org, orgs);
    return { session, refreshToken: rotated.refreshToken };
  }

  logout(rawRefresh: string): Promise<void> {
    return this.tokens.revoke(rawRefresh);
  }

  async me(userId: string, orgId: string): Promise<Omit<Session, 'accessToken' | 'expiresIn'>> {
    const orgs = await this.orgsFor(userId);
    const org = orgs.find((o) => o.id === orgId);
    if (!org) throw new ForbiddenException();
    const { accessToken: _a, expiresIn: _e, ...rest } = await this.buildSession(userId, org, orgs);
    return rest;
  }

  async previewInvite(rawToken: string) {
    const invite = await this.findInvite(rawToken);
    const existing = await this.db.global((tx) => tx.one('select 1 from users where email = $1', [invite.email]));
    return { orgName: invite.org_name, email: invite.email, role: invite.role, existingUser: Boolean(existing) };
  }

  async acceptInvite(input: AcceptInviteInput): Promise<IssuedSession> {
    const invite = await this.findInvite(input.token);
    const existing = await this.db.global((tx) =>
      tx.one<{ id: string; password_hash: string }>('select id, password_hash from users where email = $1', [invite.email]),
    );

    let userId: string;
    let newUserHash: string | null = null;
    if (existing) {
      // Joining with an existing account: prove it's yours.
      if (!(await argon2.verify(existing.password_hash, input.password))) {
        throw new UnauthorizedException('Password is incorrect for this account');
      }
      userId = existing.id;
    } else {
      if (!input.name) throw new ConflictException('Name is required to create your account');
      userId = randomUUID();
      newUserHash = await argon2.hash(input.password, ARGON_OPTS);
    }

    // One transaction: the account, the membership and the claimed invite land together or not at all.
    await this.db.tenant({ orgId: invite.org_id, userId }, async (tx) => {
      // Claim the invite conditionally, so two concurrent accepts can't both win.
      const claimed = await tx.query(
        'update invites set accepted_at = now() where id = $1 and accepted_at is null and revoked_at is null returning id',
        [invite.id],
      );
      if (!claimed.length) throw new GoneException('This invite has already been used');
      if (newUserHash) {
        await tx.query('insert into users (id, email, name, password_hash) values ($1, $2, $3, $4)', [
          userId,
          invite.email,
          input.name,
          newUserHash,
        ]);
      }
      await tx.query(
        `insert into memberships (org_id, user_id, role) values ($1, $2, $3)
         on conflict (org_id, user_id) do nothing`,
        [invite.org_id, userId, invite.role],
      );
      await audit(tx, { orgId: invite.org_id, userId }, 'member.joined', 'user', userId, { role: invite.role, via: 'invite' });
    });
    return this.issue(userId, invite.org_id);
  }

  private async findInvite(rawToken: string) {
    const invite = await this.db.global((tx) =>
      tx.one<{
        id: string;
        org_id: string;
        email: string;
        role: Role;
        expires_at: Date;
        accepted_at: Date | null;
        revoked_at: Date | null;
        org_name: string;
      }>('select * from find_invite($1)', [this.tokens.hash(rawToken)]),
    );
    if (!invite || invite.revoked_at) throw new NotFoundException('This invite link is not valid');
    if (invite.accepted_at) throw new GoneException('This invite has already been used');
    if (invite.expires_at.getTime() < Date.now()) throw new GoneException('This invite has expired');
    return invite;
  }

  private async issue(userId: string, orgId: string, knownOrgs?: OrgSummary[]): Promise<IssuedSession> {
    const orgs = knownOrgs ?? (await this.orgsFor(userId));
    const org = orgs.find((o) => o.id === orgId);
    if (!org) throw new ForbiddenException();
    const refreshToken = await this.tokens.issueRefresh(userId, org.id);
    return { session: await this.buildSession(userId, org, orgs), refreshToken };
  }

  private async buildSession(userId: string, org: OrgSummary, orgs: OrgSummary[]): Promise<Session> {
    const user = await this.db.global((tx) =>
      tx.one<{ id: string; email: string; name: string }>('select id, email, name from users where id = $1', [userId]),
    );
    if (!user) throw new UnauthorizedException();
    const { token, expiresIn } = this.tokens.signAccess({ sub: userId, org: org.id });
    return { accessToken: token, expiresIn, user, org, orgs };
  }

  private orgsFor(userId: string): Promise<OrgSummary[]> {
    // No org context: RLS limits this to the caller's own memberships.
    return this.db.asUser(userId, (tx) =>
      tx.query<OrgSummary>(
        `select o.id, o.name, o.slug, m.role from memberships m join orgs o on o.id = m.org_id
         where m.user_id = $1 order by m.created_at`,
        [userId],
      ),
    );
  }
}
