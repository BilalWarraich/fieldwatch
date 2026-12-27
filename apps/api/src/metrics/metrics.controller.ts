import { Controller, Get, Header } from '@nestjs/common';
import { Public } from '../auth/decorators';
import { registry } from './metrics';

@Controller()
export class MetricsController {
  @Public()
  @Get('metrics')
  @Header('Content-Type', registry.contentType)
  metrics(): Promise<string> {
    return registry.metrics();
  }
}
