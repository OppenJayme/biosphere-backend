import { Test } from '@nestjs/testing';
import { Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { ProvenanceSuggestionField } from './entities/specimen-suggestion.entity';
import {
  SpecimenSuggestionsService,
  containsPattern,
} from './specimen-suggestions.service';

const queryRawMock = jest.fn();

function lastSql(): Prisma.Sql {
  const calls = queryRawMock.mock.calls;
  return calls[calls.length - 1][0] as Prisma.Sql;
}

function sqlText(sql: Prisma.Sql): string {
  return sql.text.replace(/\s+/g, ' ');
}

describe('SpecimenSuggestionsService', () => {
  let service: SpecimenSuggestionsService;

  beforeEach(async () => {
    jest.resetAllMocks();
    queryRawMock.mockResolvedValue([]);
    const module = await Test.createTestingModule({
      providers: [
        SpecimenSuggestionsService,
        { provide: PrismaService, useValue: { $queryRaw: queryRawMock } },
      ],
    }).compile();
    service = module.get(SpecimenSuggestionsService);
  });

  it('matches the term literally, so % and _ typed by a curator are not wildcards', () => {
    expect(containsPattern('eagle')).toBe('%eagle%');
    expect(containsPattern('50%_off')).toBe('%50\\%\\_off%');
    expect(containsPattern('a\\b')).toBe('%a\\\\b%');
  });

  it('looks up taxa by common or scientific name among active records and maps the row', async () => {
    queryRawMock.mockResolvedValue([
      {
        common_name: 'Philippine eagle',
        scientific_name: 'Pithecophaga jefferyi',
        kingdom: 'Animalia',
        phylum: 'Chordata',
        class: 'Aves',
        order_name: 'Accipitriformes',
        family: 'Accipitridae',
        genus: 'Pithecophaga',
        species: 'jefferyi',
        ecological_role: 'Predator',
        conservation_status: 'Critically Endangered',
        record_count: 3n,
      },
    ]);

    await expect(service.taxa('eagle')).resolves.toEqual([
      {
        commonName: 'Philippine eagle',
        scientificName: 'Pithecophaga jefferyi',
        kingdom: 'Animalia',
        phylum: 'Chordata',
        class: 'Aves',
        orderName: 'Accipitriformes',
        family: 'Accipitridae',
        genus: 'Pithecophaga',
        species: 'jefferyi',
        ecologicalRole: 'Predator',
        conservationStatus: 'Critically Endangered',
        recordCount: 3,
      },
    ]);
    const sql = sqlText(lastSql());
    expect(sql).toContain("s.status <> 'ARCHIVED'");
    expect(sql).toContain('s.common_name ILIKE');
    expect(sql).toContain('s.scientific_name ILIKE');
    expect(lastSql().values).toContain('%eagle%');
  });

  it.each([
    [ProvenanceSuggestionField.COLLECTOR, 'p.collector'],
    [ProvenanceSuggestionField.DONOR, 'p.donor'],
    [ProvenanceSuggestionField.COLLECTION_LOCATION, 'p.collection_location'],
  ])('reads %s from its own whitelisted column', async (field, column) => {
    queryRawMock.mockResolvedValue([
      { value: 'J. Dela Cruz', record_count: 4n },
    ]);

    await expect(service.provenance(field, 'dela')).resolves.toEqual([
      { value: 'J. Dela Cruz', recordCount: 4 },
    ]);
    const sql = sqlText(lastSql());
    expect(sql).toContain(`${column} ILIKE`);
    expect(sql).toContain('mode() WITHIN GROUP');
    expect(lastSql().values).toContain('%dela%');
  });

  it('lists the most used provenance values when no term is given', async () => {
    await service.provenance(ProvenanceSuggestionField.DONOR);

    expect(sqlText(lastSql())).not.toContain('ILIKE');
    expect(lastSql().values).not.toContain(undefined);
  });
});
