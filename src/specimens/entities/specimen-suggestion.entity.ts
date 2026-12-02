import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export enum ProvenanceSuggestionField {
  COLLECTOR = 'COLLECTOR',
  DONOR = 'DONOR',
  COLLECTION_LOCATION = 'COLLECTION_LOCATION',
}

/** A species already in the catalog, with the taxonomy to fill in. */
export class TaxonSuggestion {
  @ApiPropertyOptional({ nullable: true, example: 'Philippine eagle' })
  commonName!: string | null;

  @ApiPropertyOptional({ nullable: true, example: 'Pithecophaga jefferyi' })
  scientificName!: string | null;

  @ApiPropertyOptional({ nullable: true }) kingdom!: string | null;
  @ApiPropertyOptional({ nullable: true }) phylum!: string | null;
  @ApiPropertyOptional({ nullable: true }) class!: string | null;
  @ApiPropertyOptional({ nullable: true }) orderName!: string | null;
  @ApiPropertyOptional({ nullable: true }) family!: string | null;
  @ApiPropertyOptional({ nullable: true }) genus!: string | null;
  @ApiPropertyOptional({ nullable: true }) species!: string | null;
  @ApiPropertyOptional({ nullable: true }) ecologicalRole!: string | null;
  @ApiPropertyOptional({ nullable: true }) conservationStatus!: string | null;

  @ApiProperty({ description: 'Active records with this name' })
  recordCount!: number;
}

/** A provenance value already used on active records. */
export class ProvenanceSuggestion {
  @ApiProperty({ example: 'J. Dela Cruz' })
  value!: string;

  @ApiProperty({ description: 'Active records using this value' })
  recordCount!: number;
}
