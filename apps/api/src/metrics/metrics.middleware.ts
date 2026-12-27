import type { NextFunction, Request, Response } from 'express';
import { httpDuration } from './metrics';

export function httpMetrics(req: Request, res: Response, next: NextFunction): void {
  const end = httpDuration.startTimer();
  res.on('finish', () => {
    const template = req.route?.path ? `${req.baseUrl}${req.route.path}` : 'unmatched';
    if (template === '/metrics') return;
    end({ method: req.method, route: template, status: String(res.statusCode) });
  });
  next();
}
