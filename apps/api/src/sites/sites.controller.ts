import { Body, Controller, Get, Injectable, Module, NotFoundException, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { siteSchema, type Site, type SiteInput } from '@fieldwatch/shared';
import { Auth, RequirePermission, type AuthContext } from '../auth/decorators';
import { audit } from '../common/audit';
import { ZodPipe } from '../common/zod.pipe';
import { DbService } from '../db/db.service';

@Injectable()
export class SitesService {
  constructor(private readonly db: DbService) {}

  list(ctx: AuthContext): Promise<Site[]> {
    return this.db.tenant(ctx, (tx) =>
      tx.query<Site>(
        `select s.id, s.name, s.code,
           (select count(*)::int from observations o where o.site_id = s.id and o.status in ('open', 'in_progress')) as "openCount"
         from sites s order by s.name`,
      ),
    );
  }

  create(ctx: AuthContext, input: SiteInput): Promise<Site> {
    return this.db.tenant(ctx, async (tx) => {
      const site = await tx.one<Site>(
        `insert into sites (org_id, name, code) values ($1, $2, $3) returning id, name, code, 0 as "openCount"`,
        [ctx.orgId, input.name, input.code],
      );
      await audit(tx, ctx, 'site.created', 'site', site!.id, input);
      return site!;
    });
  }

  update(ctx: AuthContext, id: string, input: SiteInput): Promise<Site> {
    return this.db.tenant(ctx, async (tx) => {
      const site = await tx.one<Site>(
        `update sites set name = $2, code = $3 where id = $1 returning id, name, code,
           (select count(*)::int from observations o where o.site_id = sites.id and o.status in ('open', 'in_progress')) as "openCount"`,
        [id, input.name, input.code],
      );
      if (!site) throw new NotFoundException('Site not found');
      await audit(tx, ctx, 'site.updated', 'site', id, input);
      return site;
    });
  }
}

@Controller('sites')
export class SitesController {
  constructor(private readonly sites: SitesService) {}

  @Get()
  @RequirePermission('observation:read')
  list(@Auth() auth: AuthContext) {
    return this.sites.list(auth);
  }

  @Post()
  @RequirePermission('site:manage')
  create(@Auth() auth: AuthContext, @Body(new ZodPipe(siteSchema)) body: SiteInput) {
    return this.sites.create(auth, body);
  }

  @Patch(':id')
  @RequirePermission('site:manage')
  update(@Auth() auth: AuthContext, @Param('id', new ParseUUIDPipe()) id: string, @Body(new ZodPipe(siteSchema)) body: SiteInput) {
    return this.sites.update(auth, id, body);
  }
}

@Module({ controllers: [SitesController], providers: [SitesService] })
export class SitesModule {}
