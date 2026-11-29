import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { ConfigModule } from '@nestjs/config';
import { SupabaseModule } from './supabase/supabase.module';
import { SupabaseAuthGuard } from './auth/guards/supabase-auth.guard';
import { RolesGuard } from './auth/guards/roles.guard';
import { GLOBAL_RATE_LIMIT } from './config/rate-limit.config';
// import { TestModule } from 'test/dev-sandbox.module';
import { InquiriesModule } from './inquiries/inquiries.module';
import { VisitRequestsModule } from './visit-requests/visit-requests.module';
import { AuthModule } from './auth/auth.module';
import { PrismaModule } from './prisma/prisma.module';
import { SpecimensModule } from './specimens/specimens.module';
import { SpecimenLotsModule } from './specimen-lots/specimen-lots.module';
import { StorageLocationsModule } from './storage-locations/storage-locations.module';
import { AccountInvitationsModule } from './account-invitations/account-invitations.module';
import { DeveloperModule } from './developer/developer.module';
import { FaqModule } from './faq/faq.module';
import { AuditModule } from './audit/audit.module';
import { OfflineSyncModule } from './offline-sync/offline-sync.module';
import { ExhibitsModule } from './exhibit/exhibits.module';
import { BackupModule } from './backup/backup.module';
import { NotificationsModule } from './notifications/notifications.module';
import { ReportsModule } from './reports/reports.module';
import { DashboardModule } from './dashboard/dashboard.module';
import { UserAccountsModule } from './user-accounts/user-accounts.module';
import { MailboxSyncModule } from './mailbox-sync/mailbox-sync.module';
import { MailEventsModule } from './mail-events/mail-events.module';
import { PushModule } from './push/push.module';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    SupabaseModule,
    PrismaModule,
    AuthModule,
    ExhibitsModule,
    // TestModule,
    // Broad per-IP safety ceiling. Sensitive and public submission routes
    // override this with stricter limits at their controller methods.
    ThrottlerModule.forRoot([GLOBAL_RATE_LIMIT]),
    InquiriesModule,
    VisitRequestsModule,
    MailboxSyncModule,
    MailEventsModule,
    NotificationsModule,
    PushModule,
    DeveloperModule,
    AccountInvitationsModule,
    StorageLocationsModule,
    SpecimensModule,
    SpecimenLotsModule,
    FaqModule,
    AuditModule,
    BackupModule,
    ReportsModule,
    DashboardModule,
    UserAccountsModule,
    OfflineSyncModule,
  ],
  controllers: [AppController],
  providers: [
    AppService,
    { provide: APP_GUARD, useClass: ThrottlerGuard },
    { provide: APP_GUARD, useClass: SupabaseAuthGuard },
    { provide: APP_GUARD, useClass: RolesGuard },
  ],
})
export class AppModule {}
