import { Module } from '@nestjs/common';
import { AuthModule } from './auth/auth.module';
import { DashboardModule } from './dashboard/dashboard.controller';
import { DbModule } from './db/db.module';
import { HealthController } from './health/health.controller';
import { MailModule } from './mail/mail.service';
import { MembersModule } from './members/members.controller';
import { MetricsController } from './metrics/metrics.controller';
import { NotificationsModule } from './notifications/notifications.module';
import { ObservationsModule } from './observations/observations.module';
import { RealtimeModule } from './realtime/realtime.module';
import { RedisModule } from './redis/redis.module';
import { SitesModule } from './sites/sites.controller';

@Module({
  imports: [DbModule, RedisModule, MailModule, AuthModule, RealtimeModule, NotificationsModule, ObservationsModule, SitesModule, MembersModule, DashboardModule],
  controllers: [HealthController, MetricsController],
})
export class AppModule {}
