import { Injectable } from '@nestjs/common';
import { Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import {
  ProvenanceSuggestion,
  ProvenanceSuggestionField,
  TaxonSuggestion,
} from './entities/specimen-suggestion.entity';

const SUGGESTION_LIMIT = 8;

/** Whitelisted provenance columns; the field name never reaches SQL as text. */
const PROVENANCE_COLUMNS: Record<ProvenanceSuggestionField, Prisma.Sql> = {
  [ProvenanceSuggestionField.COLLECTOR]: Prisma.sql`p.collector`,
  [ProvenanceSuggestionField.DONOR]: Prisma.sql`p.donor`,
  [ProvenanceSuggestionField.COLLECTION_LOCATION]: Prisma.sql`p.collection_location`,
};

/** `%term%` for ILIKE, with the curator's own % and _ matched literally. */
export function containsPattern(term: string): string {
  return `%${term.replace(/[\\%_]/g, (character) => `\\${character}`)}%`;
}

interface TaxonRow {
  common_name: string | null;
  scientific_name: string | null;
  kingdom: string | null;
  phylum: string | null;
  class: string | null;
  order_name: string | null;
  family: string | null;
  genus: string | null;
  species: string | null;
  ecological_role: string | null;
  conservation_status: string | null;
  record_count: bigint | number;
}

/**
 * Typing help for the cataloging forms (panel feedback, 2026-12-02), read
 * from the museum's own active records. Suggestions only: nothing is saved
 * here, and the curator can always enter a new value.
 */
@Injectable()
export class SpecimenSuggestionsService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Species already in the catalog whose common or scientific name contains
   * the term, each with the taxonomy of its most complete, most recently
   * updated record, so one pick can fill the whole classification.
   */
  async taxa(term: string): Promise<TaxonSuggestion[]> {
    const pattern = containsPattern(term);
    const rows = await this.prisma.$queryRaw<TaxonRow[]>(Prisma.sql`
      WITH matches AS (
        SELECT
          NULLIF(btrim(s.common_name), '') AS common_name,
          NULLIF(btrim(s.scientific_name), '') AS scientific_name,
          t.kingdom, t.phylum, t.class, t.order_name, t.family, t.genus,
          t.species, t.ecological_role, t.conservation_status,
          s.updated_at,
          (CASE WHEN t.kingdom IS NOT NULL THEN 1 ELSE 0 END
           + CASE WHEN t.phylum IS NOT NULL THEN 1 ELSE 0 END
           + CASE WHEN t.class IS NOT NULL THEN 1 ELSE 0 END
           + CASE WHEN t.order_name IS NOT NULL THEN 1 ELSE 0 END
           + CASE WHEN t.family IS NOT NULL THEN 1 ELSE 0 END
           + CASE WHEN t.genus IS NOT NULL THEN 1 ELSE 0 END
           + CASE WHEN t.species IS NOT NULL THEN 1 ELSE 0 END) AS filled
        FROM specimen s
        LEFT JOIN specimen_taxonomy t ON t.specimen_id = s.id
        WHERE s.status <> 'ARCHIVED'
          AND (s.common_name ILIKE ${pattern} OR s.scientific_name ILIKE ${pattern})
      ),
      grouped AS (
        SELECT DISTINCT ON (lower(coalesce(scientific_name, '')), lower(coalesce(common_name, '')))
          *,
          count(*) OVER (PARTITION BY lower(coalesce(scientific_name, '')), lower(coalesce(common_name, ''))) AS record_count
        FROM matches
        ORDER BY lower(coalesce(scientific_name, '')), lower(coalesce(common_name, '')), filled DESC, updated_at DESC
      )
      SELECT common_name, scientific_name, kingdom, phylum, class, order_name,
             family, genus, species, ecological_role, conservation_status, record_count
      FROM grouped
      ORDER BY record_count DESC, coalesce(common_name, scientific_name)
      LIMIT ${SUGGESTION_LIMIT}`);

    return rows.map((row) => ({
      commonName: row.common_name,
      scientificName: row.scientific_name,
      kingdom: row.kingdom,
      phylum: row.phylum,
      class: row.class,
      orderName: row.order_name,
      family: row.family,
      genus: row.genus,
      species: row.species,
      ecologicalRole: row.ecological_role,
      conservationStatus: row.conservation_status,
      recordCount: Number(row.record_count),
    }));
  }

  /**
   * Collector, donor or collection-location values already used on active
   * records, most used first. Spellings that differ only in case or spaces
   * count as one value, shown in its most common spelling, so the list nudges
   * curators towards one way of writing each name.
   */
  async provenance(
    field: ProvenanceSuggestionField,
    term?: string,
  ): Promise<ProvenanceSuggestion[]> {
    const column = PROVENANCE_COLUMNS[field];
    const filter = term
      ? Prisma.sql`AND ${column} ILIKE ${containsPattern(term)}`
      : Prisma.empty;
    const rows = await this.prisma.$queryRaw<
      { value: string; record_count: bigint | number }[]
    >(Prisma.sql`
      SELECT mode() WITHIN GROUP (ORDER BY btrim(${column})) AS value,
             count(*) AS record_count
      FROM specimen_provenance p
      JOIN specimen s ON s.id = p.specimen_id
      WHERE s.status <> 'ARCHIVED'
        AND ${column} IS NOT NULL
        AND btrim(${column}) <> ''
        ${filter}
      GROUP BY lower(regexp_replace(btrim(${column}), '\\s+', ' ', 'g'))
      ORDER BY record_count DESC, value
      LIMIT ${SUGGESTION_LIMIT}`);

    return rows.map((row) => ({
      value: row.value,
      recordCount: Number(row.record_count),
    }));
  }
}
