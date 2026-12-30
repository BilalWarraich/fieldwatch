import { Body, Controller, Get, Headers, Param, ParseUUIDPipe, Patch, Post, Put, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import {
  assignSchema,
  commentSchema,
  createObservationSchema,
  listObservationsQuery,
  transitionSchema,
  updateObservationSchema,
  type CreateObservationInput,
  type ListObservationsQuery,
  type TransitionInput,
  type UpdateObservationInput,
} from '@fieldwatch/shared';
import { Auth, RequirePermission, type AuthContext } from '../auth/decorators';
import { ZodPipe } from '../common/zod.pipe';
import { ObservationsService, parseIfMatch } from './observations.service';

const id = new ParseUUIDPipe({ version: undefined });

@Controller('observations')
export class ObservationsController {
  constructor(private readonly observations: ObservationsService) {}

  @Get()
  @RequirePermission('observation:read')
  list(@Auth() auth: AuthContext, @Query(new ZodPipe(listObservationsQuery)) q: ListObservationsQuery) {
    return this.observations.list(auth, q);
  }

  /** Declared before :id so "export.csv" isn't parsed as an id. */
  @Get('export.csv')
  @RequirePermission('observation:read')
  async export(@Auth() auth: AuthContext, @Query(new ZodPipe(listObservationsQuery)) q: ListObservationsQuery, @Res() res: Response) {
    const day = new Date().toISOString().slice(0, 10);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="observations-${day}.csv"`);
    res.setHeader('Cache-Control', 'no-store');
    await this.observations.exportCsv(auth, q, (chunk) => res.write(chunk));
    res.end();
  }

  @Post()
  @RequirePermission('observation:create')
  create(@Auth() auth: AuthContext, @Body(new ZodPipe(createObservationSchema)) body: CreateObservationInput) {
    return this.observations.create(auth, body);
  }

  @Get(':id')
  @RequirePermission('observation:read')
  get(@Auth() auth: AuthContext, @Param('id', id) obsId: string) {
    return this.observations.get(auth, obsId);
  }

  @Patch(':id')
  @RequirePermission('observation:update')
  update(
    @Auth() auth: AuthContext,
    @Param('id', id) obsId: string,
    @Headers('if-match') ifMatch: string | undefined,
    @Body(new ZodPipe(updateObservationSchema)) body: UpdateObservationInput,
  ) {
    return this.observations.update(auth, obsId, parseIfMatch(ifMatch), body);
  }

  @Post(':id/transitions')
  @RequirePermission('observation:update')
  transition(@Auth() auth: AuthContext, @Param('id', id) obsId: string, @Body(new ZodPipe(transitionSchema)) body: TransitionInput) {
    return this.observations.transition(auth, obsId, body);
  }

  @Put(':id/assignee')
  @RequirePermission('observation:assign')
  assign(@Auth() auth: AuthContext, @Param('id', id) obsId: string, @Body(new ZodPipe(assignSchema)) body: { assigneeId: string | null }) {
    return this.observations.assign(auth, obsId, body.assigneeId);
  }

  @Get(':id/comments')
  @RequirePermission('observation:read')
  comments(@Auth() auth: AuthContext, @Param('id', id) obsId: string) {
    return this.observations.comments(auth, obsId);
  }

  @Post(':id/comments')
  @RequirePermission('comment:create')
  addComment(@Auth() auth: AuthContext, @Param('id', id) obsId: string, @Body(new ZodPipe(commentSchema)) body: { body: string }) {
    return this.observations.addComment(auth, obsId, body.body);
  }
}
