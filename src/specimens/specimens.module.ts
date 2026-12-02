// src/specimens/specimens.module.ts
import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { SpecimenLotsModule } from '../specimen-lots/specimen-lots.module';
import { SpecimenProvenanceController } from './specimen-provenance.controller';
import { SpecimenProvenanceService } from './specimen-provenance.service';
import { SpecimenMediaController } from './specimen-media.controller';
import { SpecimenMediaService } from './specimen-media.service';
import { SpecimenTagsController } from './specimen-tags.controller';
import { SpecimenTagsService } from './specimen-tags.service';
import { SpecimenTaxonomyController } from './specimen-taxonomy.controller';
import { SpecimenTaxonomyService } from './specimen-taxonomy.service';
import { SpecimensService } from './specimens.service';
import { SpecimensController } from './specimens.controller';
import { TagsController } from './tags.controller';
import { CollectionsController } from './collections.controller';
import { CollectionsService } from './collections.service';
import { SpecimenDetailsController } from './specimen-details.controller';
import { SpecimenDetailsService } from './specimen-details.service';
import { SpecimenImportController } from './specimen-import.controller';
import { SpecimenImportService } from './specimen-import.service';
import { SpecimenAccessionService } from './specimen-accession.service';
import { SpecimenSuggestionsService } from './specimen-suggestions.service';
import { SpecimenCatalogingService } from './specimen-cataloging.service';
import { SpecimenDuplicatesController } from './specimen-duplicates.controller';
import { SpecimenDuplicatesService } from './specimen-duplicates.service';
import { SpecimenRecordService } from './specimen-record.service';

@Module({
  imports: [PrismaModule, SpecimenLotsModule],
  controllers: [
    SpecimenDetailsController,
    // Before SpecimensController, whose GET :id would otherwise claim
    // GET /specimens/possible-duplicates.
    SpecimenDuplicatesController,
    SpecimensController,
    SpecimenImportController,
    SpecimenTaxonomyController,
    SpecimenProvenanceController,
    SpecimenMediaController,
    SpecimenTagsController,
    TagsController,
    CollectionsController,
  ],
  providers: [
    SpecimenDetailsService,
    SpecimenCatalogingService,
    SpecimenAccessionService,
    SpecimensService,
    SpecimenImportService,
    SpecimenDuplicatesService,
    SpecimenTaxonomyService,
    SpecimenProvenanceService,
    SpecimenMediaService,
    SpecimenTagsService,
    CollectionsService,
    SpecimenRecordService,
    SpecimenSuggestionsService,
  ],
  exports: [
    SpecimenDetailsService,
    SpecimenCatalogingService,
    SpecimenAccessionService,
    SpecimensService,
    SpecimenImportService,
    SpecimenDuplicatesService,
    SpecimenTaxonomyService,
    SpecimenProvenanceService,
    SpecimenMediaService,
    SpecimenTagsService,
    CollectionsService,
  ],
})
export class SpecimensModule {}
