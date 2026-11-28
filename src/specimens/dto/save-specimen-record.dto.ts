import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsBoolean, IsOptional, ValidateNested } from 'class-validator';
import { CreateSpecimenLotDto } from '../../specimen-lots/dto/create-specimen-lot.dto';
import { CreateSpecimenProvenanceDto } from './create-specimen-provenance.dto';
import { CreateSpecimenTaxonomyDto } from './create-specimen-taxonomy.dto';
import { CreateSpecimenDto } from './create-specimen.dto';
import { UpdateSpecimenProvenanceDto } from './update-specimen-provenance.dto';
import { UpdateSpecimenTaxonomyDto } from './update-specimen-taxonomy.dto';
import { UpdateSpecimenDto } from './update-specimen.dto';

/**
 * The one-page catalog form (panel recommendation, 2026-11-28): every section of a
 * specimen record in one request, saved in one transaction. Sections use the same
 * validation as their own endpoints.
 */
class SpecimenRecordSectionsDto {
  @ApiPropertyOptional({ type: CreateSpecimenLotDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => CreateSpecimenLotDto)
  lot?: CreateSpecimenLotDto;

  @ApiPropertyOptional({
    description:
      'Also catalog the record in the same transaction. If any requirement is still missing, nothing is saved and the response lists missingRequirements.',
  })
  @IsOptional()
  @IsBoolean()
  catalog?: boolean;
}

export class CreateSpecimenRecordDto extends SpecimenRecordSectionsDto {
  @ApiProperty({ type: CreateSpecimenDto })
  @ValidateNested()
  @Type(() => CreateSpecimenDto)
  specimen!: CreateSpecimenDto;

  @ApiPropertyOptional({ type: CreateSpecimenTaxonomyDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => CreateSpecimenTaxonomyDto)
  taxonomy?: CreateSpecimenTaxonomyDto;

  @ApiPropertyOptional({ type: CreateSpecimenProvenanceDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => CreateSpecimenProvenanceDto)
  provenance?: CreateSpecimenProvenanceDto;
}

export class UpdateSpecimenRecordDto extends SpecimenRecordSectionsDto {
  @ApiPropertyOptional({ type: UpdateSpecimenDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => UpdateSpecimenDto)
  specimen?: UpdateSpecimenDto;

  @ApiPropertyOptional({
    type: UpdateSpecimenTaxonomyDto,
    description:
      'Updated if it exists, otherwise created when any value is given.',
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => UpdateSpecimenTaxonomyDto)
  taxonomy?: UpdateSpecimenTaxonomyDto;

  @ApiPropertyOptional({
    type: UpdateSpecimenProvenanceDto,
    description:
      'Updated if it exists, otherwise created when any value is given.',
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => UpdateSpecimenProvenanceDto)
  provenance?: UpdateSpecimenProvenanceDto;
}
