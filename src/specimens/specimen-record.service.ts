import { Injectable } from '@nestjs/common';
import type { Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { runSerializableTransaction } from '../prisma/serializable-transaction';
import type { CreateSpecimenLotDto } from '../specimen-lots/dto/create-specimen-lot.dto';
import { SpecimenLotsService } from '../specimen-lots/specimen-lots.service';
import {
  CreateSpecimenRecordDto,
  UpdateSpecimenRecordDto,
} from './dto/save-specimen-record.dto';
import type { UpdateSpecimenProvenanceDto } from './dto/update-specimen-provenance.dto';
import type { UpdateSpecimenTaxonomyDto } from './dto/update-specimen-taxonomy.dto';
import { Specimen } from './entities/specimen.entity';
import { SpecimenProvenanceService } from './specimen-provenance.service';
import { SpecimenTaxonomyService } from './specimen-taxonomy.service';
import { SpecimensService } from './specimens.service';

const CONFLICT_MESSAGE =
  'Specimen changed during the operation. Reload and try again.';
const FIRST_LOT_REASON = 'Initial lot recorded with the catalog form';

/** True when a section carries any value worth creating a row for. */
function hasAnyValue(section: object): boolean {
  return Object.values(section).some((value) =>
    typeof value === 'string'
      ? value.trim() !== ''
      : value !== null && value !== undefined,
  );
}

/**
 * Saves a whole specimen record from the one-page catalog form in one
 * serializable transaction: core details, taxonomy, provenance, a first lot,
 * and optionally cataloging. It only coordinates; each part is written by its
 * own service, so revision history, audit entries and the Cataloged-record
 * guards are the same as when the parts are saved separately. If cataloging
 * is requested and a requirement is missing, the whole save rolls back.
 */
@Injectable()
export class SpecimenRecordService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly specimens: SpecimensService,
    private readonly taxonomy: SpecimenTaxonomyService,
    private readonly provenance: SpecimenProvenanceService,
    private readonly lots: SpecimenLotsService,
  ) {}

  create(
    dto: CreateSpecimenRecordDto,
    actingCuratorAccountId: string,
  ): Promise<Specimen> {
    return runSerializableTransaction(
      this.prisma,
      async (transaction) => {
        const specimen = await this.specimens.createUncatalogedRecordFor(
          transaction,
          dto.specimen,
          actingCuratorAccountId,
          'CREATE_SPECIMEN',
          { source: 'CATALOG_FORM' },
        );
        if (dto.taxonomy && hasAnyValue(dto.taxonomy)) {
          await this.taxonomy.createInTransaction(
            transaction,
            specimen.id,
            dto.taxonomy,
            actingCuratorAccountId,
          );
        }
        if (dto.provenance && hasAnyValue(dto.provenance)) {
          await this.provenance.createInTransaction(
            transaction,
            specimen.id,
            dto.provenance,
            actingCuratorAccountId,
          );
        }
        return this.finish(
          transaction,
          specimen.id,
          dto,
          actingCuratorAccountId,
        );
      },
      CONFLICT_MESSAGE,
    );
  }

  update(
    id: string,
    dto: UpdateSpecimenRecordDto,
    actingCuratorAccountId: string,
  ): Promise<Specimen> {
    return runSerializableTransaction(
      this.prisma,
      async (transaction) => {
        if (dto.specimen) {
          await this.specimens.updateInTransaction(
            transaction,
            id,
            dto.specimen,
            actingCuratorAccountId,
          );
        }
        if (dto.taxonomy) {
          await this.saveTaxonomy(
            transaction,
            id,
            dto.taxonomy,
            actingCuratorAccountId,
          );
        }
        if (dto.provenance) {
          await this.saveProvenance(
            transaction,
            id,
            dto.provenance,
            actingCuratorAccountId,
          );
        }
        return this.finish(transaction, id, dto, actingCuratorAccountId);
      },
      CONFLICT_MESSAGE,
    );
  }

  /** Adds the first lot when one is given, then catalogs when asked. */
  private async finish(
    transaction: Prisma.TransactionClient,
    specimenId: string,
    dto: { lot?: CreateSpecimenLotDto; catalog?: boolean },
    actingCuratorAccountId: string,
  ): Promise<Specimen> {
    if (dto.lot) {
      await this.lots.createInTransaction(
        transaction,
        specimenId,
        { ...dto.lot, reason: dto.lot.reason ?? FIRST_LOT_REASON },
        actingCuratorAccountId,
      );
    }
    if (dto.catalog) {
      return this.specimens.completeCatalogingInTransaction(
        transaction,
        specimenId,
        actingCuratorAccountId,
      );
    }
    return this.specimens.findOneInTransaction(transaction, specimenId);
  }

  private async saveTaxonomy(
    transaction: Prisma.TransactionClient,
    specimenId: string,
    dto: UpdateSpecimenTaxonomyDto,
    actingCuratorAccountId: string,
  ) {
    const existing = await transaction.specimen_taxonomy.findUnique({
      where: { specimen_id: specimenId },
    });
    if (existing) {
      await this.taxonomy.updateInTransaction(
        transaction,
        specimenId,
        dto,
        actingCuratorAccountId,
      );
    } else if (hasAnyValue(dto)) {
      await this.taxonomy.createInTransaction(
        transaction,
        specimenId,
        dto,
        actingCuratorAccountId,
      );
    }
  }

  private async saveProvenance(
    transaction: Prisma.TransactionClient,
    specimenId: string,
    dto: UpdateSpecimenProvenanceDto,
    actingCuratorAccountId: string,
  ) {
    const existing = await transaction.specimen_provenance.findUnique({
      where: { specimen_id: specimenId },
    });
    if (existing) {
      await this.provenance.updateInTransaction(
        transaction,
        specimenId,
        dto,
        actingCuratorAccountId,
      );
    } else if (hasAnyValue(dto)) {
      await this.provenance.createInTransaction(
        transaction,
        specimenId,
        dto,
        actingCuratorAccountId,
      );
    }
  }
}
