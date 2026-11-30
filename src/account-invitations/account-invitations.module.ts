/** Wires invitation requests and their cross-role approval. */

import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { AccountInvitationsController } from './account-invitations.controller';
import { AccountInvitationsService } from './account-invitations.service';

@Module({
  imports: [PrismaModule],
  controllers: [AccountInvitationsController],
  providers: [AccountInvitationsService],
})
export class AccountInvitationsModule {}
