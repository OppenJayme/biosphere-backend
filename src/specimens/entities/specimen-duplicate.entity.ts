import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Specimen, SpecimenStatus } from './specimen.entity';

export enum DuplicateMatchField {
  ACCESSION_NUMBER = 'ACCESSION_NUMBER',
  SCIENTIFIC_NAME = 'SCIENTIFIC_NAME',
  COMMON_NAME = 'COMMON_NAME',
  COLLECTOR = 'COLLECTOR',
  DONOR = 'DONOR',
  COLLECTION_LOCATION = 'COLLECTION_LOCATION',
  COLLECTION_DATE = 'COLLECTION_DATE',
}

export enum DuplicateConfidence {
  /** Same accession number, or same species plus a matching collector, donor, location, or date. */
  HIGH = 'HIGH',
  /** Same scientific and common name, with no provenance to tell them apart. */
  MEDIUM = 'MEDIUM',
}

export class PossibleDuplicate {
  @ApiProperty({ description: 'The existing specimen that may be a duplicate' })
  specimenId!: string;

  @ApiPropertyOptional({ nullable: true })
  accessionNumber!: string | null;

  @ApiPropertyOptional({ nullable: true })
  scientificName!: string | null;

  @ApiPropertyOptional({ nullable: true })
  commonName!: string | null;

  @ApiProperty({ enum: SpecimenStatus })
  status!: SpecimenStatus;

  @ApiProperty({ enum: DuplicateConfidence })
  confidence!: DuplicateConfidence;

  @ApiProperty({
    enum: DuplicateMatchField,
    isArray: true,
    description: 'Fields whose values match the checked record',
  })
  matchedFields!: DuplicateMatchField[];

  @ApiProperty({
    enum: DuplicateMatchField,
    isArray: true,
    description:
      'Fields filled on both records whose values differ, shown for context. A differing collector or donor (BR-09) suppresses name-based warnings, so those two only appear here on accession-number matches.',
  })
  differingFields!: DuplicateMatchField[];

  @ApiProperty({ description: 'Human-readable warning for the curator' })
  message!: string;
}

export class SpecimenDuplicateCheckResult {
  @ApiProperty({ type: [PossibleDuplicate] })
  possibleDuplicates!: PossibleDuplicate[];

  @ApiProperty({
    description:
      'False when the duplicate lookup could not run; possibleDuplicates is then empty and does not mean "no duplicates".',
  })
  duplicateCheckAvailable!: boolean;
}

export class SpecimenCreateResult extends Specimen {
  @ApiProperty({
    type: [PossibleDuplicate],
    description:
      'Warning only (REQ-4.4-21/22): the record was saved regardless; the curator decides whether to edit or archive either record',
  })
  possibleDuplicates!: PossibleDuplicate[];

  @ApiProperty({
    description:
      'False when the post-save duplicate lookup failed. The record was still created, so do not resubmit; re-check with GET /specimens/:id/possible-duplicates.',
  })
  duplicateCheckAvailable!: boolean;
}

/** One record in a duplicate review group, with the values a curator compares. */
export class DuplicateReviewRecord {
  @ApiProperty()
  specimenId!: string;

  @ApiPropertyOptional({ nullable: true, type: String })
  accessionNumber!: string | null;

  @ApiPropertyOptional({ nullable: true, type: String })
  commonName!: string | null;

  @ApiPropertyOptional({ nullable: true, type: String })
  scientificName!: string | null;

  @ApiPropertyOptional({ nullable: true, type: String })
  specimenCategory!: string | null;

  @ApiProperty({ enum: SpecimenStatus })
  status!: SpecimenStatus;

  @ApiPropertyOptional({ nullable: true, type: String })
  collectionName!: string | null;

  @ApiPropertyOptional({ nullable: true, type: String })
  collector!: string | null;

  @ApiPropertyOptional({ nullable: true, type: String })
  donor!: string | null;

  @ApiPropertyOptional({ nullable: true, type: String })
  collectionLocation!: string | null;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    description: 'YYYY-MM-DD',
  })
  collectionDate!: string | null;

  @ApiProperty({
    description:
      'Active lots. Archiving is refused while any remain; they are resolved through the inventory workflow.',
  })
  activeLotCount!: number;

  @ApiProperty()
  updatedAt!: Date;
}

/** Why two records in a group matched, using the same rules as the live check. */
export class DuplicateReviewMatch {
  @ApiProperty()
  firstSpecimenId!: string;

  @ApiProperty()
  secondSpecimenId!: string;

  @ApiProperty({ enum: DuplicateConfidence })
  confidence!: DuplicateConfidence;

  @ApiProperty({ enum: DuplicateMatchField, isArray: true })
  matchedFields!: DuplicateMatchField[];

  @ApiProperty({ enum: DuplicateMatchField, isArray: true })
  differingFields!: DuplicateMatchField[];

  @ApiProperty()
  message!: string;
}

/** Records connected by one or more matches (A~B and B~C put A, B and C together). */
export class DuplicateReviewGroup {
  @ApiProperty({ type: [DuplicateReviewRecord] })
  records!: DuplicateReviewRecord[];

  @ApiProperty({ type: [DuplicateReviewMatch] })
  matches!: DuplicateReviewMatch[];
}

export class DuplicateReviewResult {
  @ApiProperty({
    description:
      'Distinct active records that match at least one other active record. The dashboard shows this same number.',
  })
  recordCount!: number;

  @ApiProperty({ description: 'Number of groups' })
  groupCount!: number;

  @ApiProperty({ type: [DuplicateReviewGroup] })
  groups!: DuplicateReviewGroup[];
}
