import { INestApplication, ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types';
import { PrismaService } from '../src/prisma/prisma.service';
import { FAQ_AI_PROVIDER, AiProviderError } from '../src/faq/ai/ai-provider';
import { FaqAiComposerService } from '../src/faq/ai/faq-ai-composer.service';
import { FaqAssistantController } from '../src/faq/faq-assistant.controller';
import { FaqAssistantService } from '../src/faq/faq-assistant.service';

// Real controller, DTO, matcher and composer. Only database/provider are synthetic;
// no AppModule/.env, live credentials, remote calls, or scheduled jobs are loaded.
describe('Conversational approved FAQ answers (isolated HTTP)', () => {
  const saturday = {
    id: '11111111-1111-4111-8111-111111111111',
    question: 'What are the Saturday opening hours?',
    answer: 'Saturday visiting hours are 8:00-11:00 AM only.',
    alternative_wording: ['Can I visit on Saturday afternoon?'],
    keywords: ['Saturday', 'hours'],
    category: 'Visit',
    status: 'ACTIVE',
  };
  const friday = {
    ...saturday,
    id: '22222222-2222-4222-8222-222222222222',
    question: 'What are the Friday opening hours?',
    answer: 'Friday visiting hours are 8:00-11:00 AM and 1:00-4:00 PM.',
    alternative_wording: [],
    keywords: ['Friday', 'hours'],
  };
  const group = {
    ...saturday,
    id: '33333333-3333-4333-8333-333333333333',
    question: 'What is the maximum tour batch size?',
    answer:
      'A maximum of 50 visitors can join one batch. For groups larger than 50, send a General Inquiry to coordinate batches with the Curator.',
    alternative_wording: ['Can our group of 60 visitors book one tour batch?'],
    keywords: ['batch', 'maximum'],
  };
  const cancel = {
    ...saturday,
    id: '44444444-4444-4444-8444-444444444444',
    question: 'How do I cancel my visit request?',
    answer: 'Send a General Inquiry with your reference number to the Curator.',
    alternative_wording: [],
    keywords: ['cancel'],
  };
  let app: INestApplication<App>;
  let entries: (typeof saturday)[];
  let settings: Record<string, string>;
  let generate: jest.Mock;
  let read: jest.Mock;

  beforeEach(async () => {
    entries = [saturday, friday, group, cancel];
    settings = {
      CHATBOT_AI_ENABLED: 'true',
      CHATBOT_AI_CONVERSATIONAL_ENABLED: 'true',
      CHATBOT_AI_MAX_PER_CLIENT_PER_HOUR: '10',
      CHATBOT_AI_DAILY_LIMIT: '200',
    };
    generate = jest.fn().mockResolvedValue({ status: 'NO_ANSWER' });
    read = jest.fn(({ where }: { where: { status: string } }) =>
      entries.filter((entry) => entry.status === where.status),
    );
    const module = await Test.createTestingModule({
      controllers: [FaqAssistantController],
      providers: [
        FaqAssistantService,
        FaqAiComposerService,
        {
          provide: ConfigService,
          useValue: { get: (key: string) => settings[key] },
        },
        { provide: PrismaService, useValue: { faq_entry: { findMany: read } } },
        {
          provide: FAQ_AI_PROVIDER,
          useValue: {
            label: 'synthetic',
            isConfigured: () => true,
            generateJson: generate,
          },
        },
      ],
    }).compile();
    app = module.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        transform: true,
        forbidNonWhitelisted: true,
      }),
    );
    await app.init();
  });

  afterEach(async () => {
    await app.close();
  });

  function answer(text: string, id = saturday.id) {
    generate.mockResolvedValue({
      status: 'ANSWER',
      answer: text,
      sourceIds: [id],
    });
  }

  const ask = (body: Record<string, unknown>) =>
    request(app.getHttpServer())
      .post('/faq/assistant/ask')
      .send(body)
      .expect(200);

  it('answers the afternoon question conversationally from the direct approved match', async () => {
    const text =
      'Saturday hours are 8:00 AM to 11:00 AM only, so afternoon visits are outside opening hours.';
    answer(text);
    const response = await ask({
      question: 'Can I visit on Saturday afternoon?',
    });
    expect(response.body).toMatchObject({
      outcome: 'ANSWERED',
      assisted: true,
      answer: { id: saturday.id, answer: text },
      sources: [{ id: saturday.id }],
      redirect: null,
    });
    const payload = JSON.parse(
      (generate.mock.calls[0][0] as { prompt: string }).prompt,
    ) as { SOURCES: Array<{ id: string }>; latestQuestion: string };
    expect(payload.SOURCES.map((entry) => entry.id)).toEqual([saturday.id]);
    expect(payload.latestQuestion).toBe('Can I visit on Saturday afternoon?');
    expect(saturday.answer).toBe(
      'Saturday visiting hours are 8:00-11:00 AM only.',
    );
  });

  it('retrieves Friday facts for a follow-up, without borrowing Saturday hours', async () => {
    answer(
      'Friday hours are 8:00 AM to 11:00 AM and 1:00 PM to 4:00 PM.',
      friday.id,
    );
    const response = await ask({
      question: 'How about Friday?',
      contextFaqId: saturday.id,
      history: ['Can I visit on Saturday afternoon?'],
    });
    expect(response.body).toMatchObject({
      assisted: true,
      answer: { id: friday.id },
    });
    const payload = JSON.parse(
      (generate.mock.calls[0][0] as { prompt: string }).prompt,
    ) as { SOURCES: Array<{ id: string }>; previousTopic: string };
    expect(payload.SOURCES.map((entry) => entry.id)).toEqual([friday.id]);
    expect(payload.previousTopic).toBe(saturday.question);
  });

  it('can retrieve the Saturday source without requiring an exact question alias', async () => {
    entries[0] = { ...saturday, alternative_wording: [] };
    answer(
      'Saturday visiting hours are 8:00 AM to 11:00 AM only, so afternoon visits are outside opening hours.',
    );
    const response = await ask({
      question: 'Can I visit on Saturday afternoon?',
    });
    expect(response.body).toMatchObject({
      outcome: 'ANSWERED',
      assisted: true,
      answer: { id: saturday.id },
    });
  });

  it.each([
    { status: 'NO_ANSWER', answer: '', sourceIds: [] },
    { status: 'CLARIFY', answer: 'Which Saturday hours?', sourceIds: [] },
    { status: 'ANSWER', answer: 'Saturday hours.', sourceIds: [friday.id] },
    { status: 'ANSWER', answer: 'x'.repeat(701), sourceIds: [saturday.id] },
  ])(
    'retains the direct answer for a refusal, clarification or invalid rewrite: %#',
    async (raw) => {
      generate.mockResolvedValue(raw);
      const response = await ask({ question: saturday.question });
      expect(response.body).toMatchObject({
        assisted: false,
        sources: [],
        answer: { answer: saturday.answer },
      });
    },
  );

  it.each(['CHATBOT_AI_ENABLED', 'CHATBOT_AI_CONVERSATIONAL_ENABLED'])(
    'retains exact direct answers when %s is disabled',
    async (flag) => {
      settings[flag] = 'false';
      answer('Saturday hours are 8:00 AM to 11:00 AM.');
      const response = await ask({ question: saturday.question });
      expect(response.body).toMatchObject({
        assisted: false,
        sources: [],
        answer: { answer: saturday.answer },
      });
      expect(generate).not.toHaveBeenCalled();
    },
  );

  it('opens source selections verbatim without another model call', async () => {
    const response = await ask({
      question: saturday.question,
      selectedFaqId: saturday.id,
    });
    expect(response.body).toMatchObject({
      assisted: false,
      answer: { answer: saturday.answer },
    });
    expect(generate).not.toHaveBeenCalled();
  });

  it('falls back to the approved hours when generation bridges a closed period', async () => {
    answer('Friday hours are 11 AM to 1 PM.', friday.id);
    const response = await ask({ question: friday.question });
    expect(response.body).toMatchObject({
      assisted: false,
      sources: [],
      answer: { answer: friday.answer },
    });
  });

  it.each([
    ['changed AM to PM', 'Saturday hours are 8:00 AM to 11:00 PM.'],
    ['invented fee', 'Saturday admission costs 100 pesos.'],
    ['invented day', 'Sunday hours are 8:00 AM to 11:00 AM.'],
    ['booking claim', 'Your visit has been confirmed for Saturday.'],
  ])('returns original approved wording for %s', async (_label, text) => {
    answer(text);
    const response = await ask({ question: saturday.question });
    expect(response.body).toMatchObject({
      assisted: false,
      sources: [],
      answer: { answer: saturday.answer },
    });
  });

  it.each(['timeout', 'unavailable', 'rate_limited'] as const)(
    'falls back without retries after %s',
    async (kind) => {
      generate.mockRejectedValue(new AiProviderError(kind));
      for (let i = 0; i < 2; i++) {
        const response = await ask({ question: saturday.question });
        expect(response.body).toMatchObject({
          assisted: false,
          answer: { answer: saturday.answer },
        });
      }
      expect(generate).toHaveBeenCalledTimes(1);
    },
  );

  it.each(['CHATBOT_AI_MAX_PER_CLIENT_PER_HOUR', 'CHATBOT_AI_DAILY_LIMIT'])(
    'falls back once %s is exhausted',
    async (limit) => {
      settings[limit] = '1';
      answer('Saturday hours are 8:00 AM to 11:00 AM.');
      expect((await ask({ question: saturday.question })).body.assisted).toBe(
        true,
      );
      expect((await ask({ question: saturday.question })).body).toMatchObject({
        assisted: false,
        answer: { answer: saturday.answer },
      });
      expect(generate).toHaveBeenCalledTimes(1);
    },
  );

  it('keeps backend-owned referrals for oversized groups, booking and cancellation', async () => {
    const oversized = 'Can our group of 60 visitors book one tour batch?';
    answer(
      'For groups larger than 50, send a General Inquiry to coordinate batches with the Curator.',
      group.id,
    );
    expect((await ask({ question: oversized })).body).toMatchObject({
      assisted: true,
      redirect: 'GENERAL_INQUIRY',
      message: null,
    });
    answer('A maximum of 50 visitors can join one batch.', group.id);
    expect(
      (
        await ask({
          question: 'Can our group of 25 visitors book one tour batch?',
        })
      ).body,
    ).toMatchObject({ assisted: true, redirect: 'VISIT_REQUEST' });
    answer(cancel.answer, cancel.id);
    expect((await ask({ question: cancel.question })).body).toMatchObject({
      assisted: true,
      redirect: 'GENERAL_INQUIRY',
    });
  });

  it('excludes inactive/archived knowledge and never passes a stale choice to generation', async () => {
    entries = [
      { ...saturday, status: 'INACTIVE' },
      { ...friday, status: 'ARCHIVED' },
    ];
    const response = await ask({
      question: saturday.question,
      selectedFaqId: saturday.id,
    });
    expect(response.body).toMatchObject({
      outcome: 'NO_MATCH',
      assisted: false,
      answer: null,
    });
    expect(generate).not.toHaveBeenCalled();
    expect(read).toHaveBeenCalledWith(
      expect.objectContaining({ where: { status: 'ACTIVE' } }),
    );
  });

  it('keeps clarification deterministic and falls back on unsupported questions', async () => {
    entries = [saturday, { ...saturday, id: friday.id }];
    expect((await ask({ question: saturday.question })).body.outcome).toBe(
      'CLARIFICATION_NEEDED',
    );
    expect(generate).not.toHaveBeenCalled();
    entries = [];
    expect(
      (await ask({ question: 'Who discovered this unknown species?' })).body,
    ).toMatchObject({
      outcome: 'NO_MATCH',
      answer: null,
      redirect: 'GENERAL_INQUIRY',
    });
    expect(generate).not.toHaveBeenCalled();
  });

  it('bounds history and accepts an empty history for a new conversation', async () => {
    await request(app.getHttpServer())
      .post('/faq/assistant/ask')
      .send({ question: saturday.question, history: Array(5).fill('previous') })
      .expect(400);
    await ask({ question: saturday.question, history: [] });
    const payload = JSON.parse(
      (generate.mock.calls[0][0] as { prompt: string }).prompt,
    ) as { earlierVisitorQuestions: string[]; previousTopic: null };
    expect(payload.earlierVisitorQuestions).toEqual([]);
    expect(payload.previousTopic).toBeNull();
  });
});
