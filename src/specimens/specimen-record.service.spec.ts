import { BadRequestException } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { PrismaService } from '../prisma/prisma.service';
import { SpecimenLotsService } from '../specimen-lots/specimen-lots.service';
import { SpecimenProvenanceService } from './specimen-provenance.service';
import { SpecimenRecordService } from './specimen-record.service';
import { SpecimenTaxonomyService } from './specimen-taxonomy.service';
import { SpecimensService } from './specimens.service';

const ACCOUNT_ID = '22222222-2222-4222-8222-222222222222';
const SPECIMEN_ID = '33333333-3333-4333-8333-333333333333';
const UNIT_ID = '44444444-4444-4444-8444-444444444444';

const transaction = {
  specimen_taxonomy: { findUnique: jest.fn() },
  specimen_provenance: { findUnique: jest.fn() },
};
const prismaMock = {
  $transaction: jest.fn((operation: (tx: typeof transaction) => unknown) =>
    Promise.resolve(operation(transaction)),
  ),
};
const specimens = {
  createUncatalogedRecordFor: jest.fn(),
  updateInTransaction: jest.fn(),
  completeCatalogingInTransaction: jest.fn(),
  findOneInTransaction: jest.fn(),
};
const taxonomy = {
  createInTransaction: jest.fn(),
  updateInTransaction: jest.fn(),
};
const provenance = {
  createInTransaction: jest.fn(),
  updateInTransaction: jest.fn(),
};
const lots = { createInTransaction: jest.fn() };

const draft = { id: SPECIMEN_ID, status: 'UNCATALOGED' };
const cataloged = { id: SPECIMEN_ID, status: 'CATALOGED' };
const lot = { storageUnitId: UNIT_ID, conditionClass: 'Good', quantity: 2 };

describe('SpecimenRecordService', () => {
  let service: SpecimenRecordService;

  beforeEach(async () => {
    jest.clearAllMocks();
    specimens.createUncatalogedRecordFor.mockResolvedValue(draft);
    specimens.findOneInTransaction.mockResolvedValue(draft);
    specimens.completeCatalogingInTransaction.mockResolvedValue(cataloged);
    transaction.specimen_taxonomy.findUnique.mockResolvedValue(null);
    transaction.specimen_provenance.findUnique.mockResolvedValue(null);

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        SpecimenRecordService,
        { provide: PrismaService, useValue: prismaMock },
        { provide: SpecimensService, useValue: specimens },
        { provide: SpecimenTaxonomyService, useValue: taxonomy },
        { provide: SpecimenProvenanceService, useValue: provenance },
        { provide: SpecimenLotsService, useValue: lots },
      ],
    }).compile();
    service = module.get(SpecimenRecordService);
  });

  describe('create', () => {
    it('writes every section and catalogs in one serializable transaction', async () => {
      const result = await service.create(
        {
          specimen: { commonName: 'Magellan birdwing' },
          taxonomy: { kingdom: 'Animalia' },
          provenance: {
            collectionDate: '2020-01-01',
            preservationType: 'Dry',
            preservationMethod: 'Pinned',
          },
          lot,
          catalog: true,
        },
        ACCOUNT_ID,
      );

      expect(prismaMock.$transaction).toHaveBeenCalledTimes(1);
      const [transactionCall] = prismaMock.$transaction.mock
        .calls as unknown as [[unknown, unknown]];
      expect(transactionCall[1]).toMatchObject({
        isolationLevel: 'Serializable',
      });
      expect(specimens.createUncatalogedRecordFor).toHaveBeenCalledWith(
        transaction,
        { commonName: 'Magellan birdwing' },
        ACCOUNT_ID,
        'CREATE_SPECIMEN',
        { source: 'CATALOG_FORM' },
      );
      expect(taxonomy.createInTransaction).toHaveBeenCalledWith(
        transaction,
        SPECIMEN_ID,
        { kingdom: 'Animalia' },
        ACCOUNT_ID,
      );
      expect(provenance.createInTransaction).toHaveBeenCalledTimes(1);
      expect(lots.createInTransaction).toHaveBeenCalledWith(
        transaction,
        SPECIMEN_ID,
        { ...lot, reason: 'Initial lot recorded with the catalog form' },
        ACCOUNT_ID,
      );
      expect(specimens.completeCatalogingInTransaction).toHaveBeenCalledWith(
        transaction,
        SPECIMEN_ID,
        ACCOUNT_ID,
      );
      expect(result).toBe(cataloged);
    });

    it('saves a draft without empty sections, a lot, or cataloging', async () => {
      const result = await service.create(
        {
          specimen: { commonName: 'Atlas moth' },
          taxonomy: { kingdom: null, phylum: '  ' },
          provenance: {},
        },
        ACCOUNT_ID,
      );

      expect(taxonomy.createInTransaction).not.toHaveBeenCalled();
      expect(provenance.createInTransaction).not.toHaveBeenCalled();
      expect(lots.createInTransaction).not.toHaveBeenCalled();
      expect(specimens.completeCatalogingInTransaction).not.toHaveBeenCalled();
      expect(result).toBe(draft);
    });

    it('keeps a reason given for the first lot', async () => {
      await service.create(
        {
          specimen: { commonName: 'Atlas moth' },
          lot: { ...lot, reason: 'Donated set' },
        },
        ACCOUNT_ID,
      );
      expect(lots.createInTransaction.mock.calls[0][2]).toMatchObject({
        reason: 'Donated set',
      });
    });

    it('fails the whole save when cataloging is refused', async () => {
      specimens.completeCatalogingInTransaction.mockRejectedValue(
        new BadRequestException({ missingRequirements: ['Taxonomic kingdom'] }),
      );
      await expect(
        service.create(
          { specimen: { commonName: 'Atlas moth' }, catalog: true },
          ACCOUNT_ID,
        ),
      ).rejects.toBeInstanceOf(BadRequestException);
      // The error escapes the transaction callback, so Prisma rolls every write back.
      expect(prismaMock.$transaction).toHaveBeenCalledTimes(1);
    });
  });

  describe('update', () => {
    it('updates existing taxonomy and provenance and adds a first lot', async () => {
      transaction.specimen_taxonomy.findUnique.mockResolvedValue({
        specimen_id: SPECIMEN_ID,
      });
      transaction.specimen_provenance.findUnique.mockResolvedValue({
        specimen_id: SPECIMEN_ID,
      });

      await service.update(
        SPECIMEN_ID,
        {
          specimen: { collectionId: UNIT_ID },
          taxonomy: { kingdom: 'Animalia' },
          provenance: { preservationType: 'Wet' },
          lot,
        },
        ACCOUNT_ID,
      );

      expect(specimens.updateInTransaction).toHaveBeenCalledWith(
        transaction,
        SPECIMEN_ID,
        { collectionId: UNIT_ID },
        ACCOUNT_ID,
      );
      expect(taxonomy.updateInTransaction).toHaveBeenCalledTimes(1);
      expect(taxonomy.createInTransaction).not.toHaveBeenCalled();
      expect(provenance.updateInTransaction).toHaveBeenCalledTimes(1);
      expect(lots.createInTransaction).toHaveBeenCalledTimes(1);
      expect(specimens.completeCatalogingInTransaction).not.toHaveBeenCalled();
    });

    it('creates a missing section only when it has a value', async () => {
      await service.update(
        SPECIMEN_ID,
        { taxonomy: { kingdom: 'Animalia' }, provenance: { collector: null } },
        ACCOUNT_ID,
      );
      expect(taxonomy.createInTransaction).toHaveBeenCalledTimes(1);
      expect(provenance.createInTransaction).not.toHaveBeenCalled();
      expect(provenance.updateInTransaction).not.toHaveBeenCalled();
    });

    it('skips sections that were not sent and catalogs when asked', async () => {
      const result = await service.update(
        SPECIMEN_ID,
        { catalog: true },
        ACCOUNT_ID,
      );
      expect(specimens.updateInTransaction).not.toHaveBeenCalled();
      expect(transaction.specimen_taxonomy.findUnique).not.toHaveBeenCalled();
      expect(result).toBe(cataloged);
    });
  });
});
