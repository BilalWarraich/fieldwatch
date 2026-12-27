import 'reflect-metadata';
import { RequestMethod, type INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import cookieParser from 'cookie-parser';
import { randomUUID } from 'node:crypto';
import helmet from 'helmet';
import pino from 'pino';
import { pinoHttp } from 'pino-http';
import { AppModule } from './app.module';
import { ErrorsFilter } from './common/pg-errors.filter';
import { config } from './config';
import { httpMetrics } from './metrics/metrics.middleware';
import { RedisIoAdapter } from './realtime/redis-io.adapter';

/** Build the app. Shared by main.ts and the e2e tests, so tests exercise the real wiring. */
export async function createApp(opts: { logger?: boolean } = {}): Promise<INestApplication> {
  const cfg = config();
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    logger: opts.logger === false ? false : ['error', 'warn', 'log'],
  });
  app.set('trust proxy', 1);
  app.use(helmet());
  app.use(cookieParser());
  app.use(httpMetrics);
  if (opts.logger !== false) {
    app.use(
      pinoHttp({
        logger: pino({ level: cfg.LOG_LEVEL, redact: ['req.headers.authorization', 'req.headers.cookie', 'res.headers["set-cookie"]'] }),
        serializers: {
          req: (req: { id: string; method: string; url: string }) => ({ id: req.id, method: req.method, url: req.url }),
          res: (res: { statusCode: number }) => ({ statusCode: res.statusCode }),
        },
        genReqId: (req) => (req.headers['x-request-id'] as string) ?? randomUUID(),
        autoLogging: { ignore: (req) => ['/metrics', '/healthz', '/readyz'].includes(req.url ?? '') },
      }),
    );
  }
  app.enableCors({ origin: cfg.WEB_ORIGIN, credentials: true });
  app.setGlobalPrefix('api', {
    exclude: [
      { path: 'metrics', method: RequestMethod.GET },
      { path: 'healthz', method: RequestMethod.GET },
      { path: 'readyz', method: RequestMethod.GET },
    ],
  });
  app.useGlobalFilters(new ErrorsFilter());
  const io = new RedisIoAdapter(app, cfg.REDIS_URL);
  io.connect();
  app.useWebSocketAdapter(io);
  app.enableShutdownHooks();
  return app;
}
