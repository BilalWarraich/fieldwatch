import { BadRequestException, Body, Controller, Get, HttpCode, Param, Post, Req, Res, UnauthorizedException } from '@nestjs/common';
import {
  acceptInviteSchema,
  forgotPasswordSchema,
  loginSchema,
  resetPasswordSchema,
  signupSchema,
  type AcceptInviteInput,
  type LoginInput,
  type ResetPasswordInput,
  type SignupInput,
} from '@fieldwatch/shared';
import type { CookieOptions, Request, Response } from 'express';
import { z } from 'zod';
import { config } from '../config';
import { ZodPipe } from '../common/zod.pipe';
import { RedisService } from '../redis/redis.service';
import { AuthService, type IssuedSession } from './auth.service';
import { Auth, Public, type AuthContext } from './decorators';
import { PasswordResetService } from './password-reset.service';
import { rateLimit } from './rate-limit';

export const REFRESH_COOKIE = 'fw_refresh';

const refreshBody = z.object({ orgId: z.uuid().optional() }).default({});

@Controller('auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly passwords: PasswordResetService,
    private readonly redis: RedisService,
  ) {}

  @Public()
  @Post('signup')
  async signup(@Body(new ZodPipe(signupSchema)) body: SignupInput, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    await rateLimit(this.redis.client, `rl:signup:${req.ip}`, 20, 3600);
    return this.send(res, await this.auth.signup(body));
  }

  @Public()
  @Post('login')
  @HttpCode(200)
  async login(@Body(new ZodPipe(loginSchema)) body: LoginInput, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    await rateLimit(this.redis.client, `rl:login:${req.ip}:${body.email}`, config().LOGIN_RATE_LIMIT, 900);
    return this.send(res, await this.auth.login(body));
  }

  /**
   * Uses the httpOnly cookie. The custom header forces a CORS preflight, so another
   * site can't trigger a refresh with the user's cookie (on top of SameSite=Lax).
   */
  @Public()
  @Post('refresh')
  @HttpCode(200)
  async refresh(@Body(new ZodPipe(refreshBody)) body: { orgId?: string }, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    if (req.header('x-requested-with') !== 'fieldwatch') throw new BadRequestException('Missing X-Requested-With header');
    const raw = req.cookies?.[REFRESH_COOKIE] as string | undefined;
    if (!raw) throw new UnauthorizedException('No session');
    try {
      return this.send(res, await this.auth.refresh(raw, body.orgId));
    } catch (err) {
      if ((err as { status?: number }).status === 401) res.clearCookie(REFRESH_COOKIE, this.cookieOptions());
      throw err;
    }
  }

  @Public()
  @Post('logout')
  @HttpCode(204)
  async logout(@Req() req: Request, @Res({ passthrough: true }) res: Response): Promise<void> {
    const raw = req.cookies?.[REFRESH_COOKIE] as string | undefined;
    if (raw) await this.auth.logout(raw);
    res.clearCookie(REFRESH_COOKIE, this.cookieOptions());
  }

  @Get('me')
  me(@Auth() auth: AuthContext) {
    return this.auth.me(auth.userId, auth.orgId);
  }

  @Public()
  @Get('invites/:token')
  previewInvite(@Param('token') token: string) {
    return this.auth.previewInvite(token);
  }

  @Public()
  @Post('invites/accept')
  async acceptInvite(@Body(new ZodPipe(acceptInviteSchema)) body: AcceptInviteInput, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    await rateLimit(this.redis.client, `rl:invite:${req.ip}`, 20, 900);
    return this.send(res, await this.auth.acceptInvite(body));
  }

  /** Always 202, whether or not the email has an account. */
  @Public()
  @Post('password/forgot')
  @HttpCode(202)
  async forgotPassword(@Body(new ZodPipe(forgotPasswordSchema)) body: { email: string }, @Req() req: Request) {
    await rateLimit(this.redis.client, `rl:forgot:${req.ip}:${body.email}`, 5, 3600);
    await this.passwords.request(body.email);
    return { message: 'If an account exists for that email, a reset link is on its way.' };
  }

  @Public()
  @Post('password/reset')
  @HttpCode(204)
  async resetPassword(@Body(new ZodPipe(resetPasswordSchema)) body: ResetPasswordInput, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    await rateLimit(this.redis.client, `rl:reset:${req.ip}`, 20, 900);
    await this.passwords.reset(body.token, body.password);
    res.clearCookie(REFRESH_COOKIE, this.cookieOptions());
  }

  private send(res: Response, issued: IssuedSession) {
    res.cookie(REFRESH_COOKIE, issued.refreshToken, {
      ...this.cookieOptions(),
      maxAge: config().REFRESH_TOKEN_TTL_DAYS * 86_400_000,
    });
    return issued.session;
  }

  private cookieOptions(): CookieOptions {
    return { httpOnly: true, sameSite: 'lax', secure: config().NODE_ENV === 'production', path: '/api/auth' };
  }
}
