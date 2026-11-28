/** Wires the protected, read-only curator dashboard summary. */

import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { SpecimensModule } from '../specimens/specimens.module';
import { DashboardController } from './dashboard.controller';
import { DashboardService } from './dashboard.service';

@Module({
  imports: [PrismaModule, SpecimensModule],
  controllers: [DashboardController],
  providers: [DashboardService],
})
export class DashboardModule {}
