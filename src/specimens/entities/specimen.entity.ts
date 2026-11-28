import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export enum SpecimenStatus {
  UNCATALOGED = 'UNCATALOGED',
  CATALOGED = 'CATALOGED',
  ARCHIVED = 'ARCHIVED',
}

export enum SpecimenGender {
  MALE = 'MALE',
  FEMALE = 'FEMALE',
  UNKNOWN = 'UNKNOWN',
  NOT_APPLICABLE = 'NOT_APPLICABLE',
}

export class Specimen {
  @ApiProperty()
  id!: string;

  @ApiPropertyOptional({ nullable: true })
  collectionId!: string | null;

  @ApiPropertyOptional({
    description: 'Nullable until assigned or confirmed (REQ-4.4-03)',
    nullable: true,
  })
  accessionNumber!: string | null;

  @ApiPropertyOptional({ nullable: true })
  specimenCategory!: string | null;

  @ApiPropertyOptional({ nullable: true })
  scientificName!: string | null;

  @ApiPropertyOptional({ nullable: true })
  commonName!: string | null;

  @ApiPropertyOptional({ enum: SpecimenGender, nullable: true })
  gender!: SpecimenGender | null;

  @ApiPropertyOptional({ nullable: true })
  classificationStatus!: string | null;

  @ApiProperty({ enum: SpecimenStatus })
  status!: SpecimenStatus;

  @ApiProperty({
    default: false,
    description:
      'Curator-controlled eligibility; it does not publish the full record',
  })
  publicDisplay!: boolean;

  @ApiPropertyOptional({ nullable: true })
  remarks!: string | null;

  @ApiProperty()
  createdBy!: string;

  @ApiPropertyOptional({ nullable: true })
  updatedBy!: string | null;

  @ApiPropertyOptional({ nullable: true })
  archivedBy!: string | null;

  @ApiPropertyOptional({ nullable: true })
  archivedAt!: Date | null;

  @ApiProperty()
  createdAt!: Date;

  @ApiProperty()
  updatedAt!: Date;
}

export class SpecimenSearchStorageUnit {
  @ApiProperty()
  id!: string;

  @ApiProperty()
  label!: string;

  @ApiProperty()
  unitType!: string;

  @ApiProperty({
    example: 'Zoology Room › Cabinet A › Drawer 1',
    description: 'Room-to-unit path derived from the storage hierarchy',
  })
  pathLabel!: string;
}

/** Catalog row with the columns the curator specimen table displays. */
export class SpecimenCatalogProgress {
  @ApiProperty({ description: 'Catalog requirements the record meets' })
  passed!: number;

  @ApiProperty({ description: 'Number of catalog requirements' })
  total!: number;

  @ApiProperty({
    type: [String],
    description: 'Labels of the requirements the record does not meet yet',
  })
  missing!: string[];
}

export class SpecimenSearchItem extends Specimen {
  @ApiProperty({ nullable: true, type: String })
  family!: string | null;

  @ApiProperty({ nullable: true, type: String })
  collector!: string | null;

  @ApiProperty({ description: 'Sum of active lot quantities' })
  totalQuantity!: number;

  @ApiProperty({
    type: [String],
    description: 'Distinct condition classes of the active lots',
  })
  conditionClasses!: string[];

  @ApiProperty({
    type: [SpecimenSearchStorageUnit],
    description: 'Distinct storage units holding the active lots',
  })
  storageUnits!: SpecimenSearchStorageUnit[];

  @ApiProperty({
    type: SpecimenCatalogProgress,
    description:
      'Catalog checklist progress, evaluated like GET /specimens/:id/catalog-readiness',
  })
  catalogProgress!: SpecimenCatalogProgress;
}

export class SpecimenPage {
  @ApiProperty({ type: [SpecimenSearchItem] })
  items!: SpecimenSearchItem[];

  @ApiProperty()
  total!: number;

  @ApiProperty()
  page!: number;

  @ApiProperty()
  limit!: number;
}
