import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsEnum,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
} from 'class-validator';
import { trimString } from '../../common/transforms/trim-string.transform';
import { ProvenanceSuggestionField } from '../entities/specimen-suggestion.entity';

export class TaxonSuggestionsQueryDto {
  @ApiProperty({
    description: 'Part of a common or scientific name, at least 2 characters',
    minLength: 2,
    maxLength: 100,
  })
  @Transform(trimString)
  @IsString()
  @MinLength(2)
  @MaxLength(100)
  q!: string;
}

export class ProvenanceSuggestionsQueryDto {
  @ApiProperty({ enum: ProvenanceSuggestionField })
  @IsEnum(ProvenanceSuggestionField)
  field!: ProvenanceSuggestionField;

  @ApiPropertyOptional({
    description: 'Part of the value; omitted, the most used values are listed',
    maxLength: 255,
  })
  @IsOptional()
  @Transform(trimString)
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  q?: string;
}
