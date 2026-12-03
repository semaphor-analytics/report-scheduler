import { jest } from '@jest/globals';
import type { ChunkResult, CompactionInput } from './types';

jest.unstable_mockModule('./lib/api-client', () => ({
  ExportQueryRejectedError: class ExportQueryRejectedError extends Error {
    readonly retryable = false;
  },
  completeJob: jest.fn(),
  fetchExportJobConfig: jest.fn(),
  rejectExportResponse: jest.fn(),
  updateJobStatus: jest.fn(),
}));
jest.unstable_mockModule('./lib/compactor', () => ({
  cleanupChunks: jest.fn(),
  compactChunks: jest.fn(),
}));
jest.unstable_mockModule('./lib/s3-client', () => ({
  fetchObjectText: jest.fn(),
  fetchRawTemporalClassificationByKey: jest.fn(),
}));

const { handler } = await import('./app');
const { completeJob, fetchExportJobConfig, updateJobStatus } = await import('./lib/api-client');

/** A table job's input, with the query and formatting its config route serves. */
type JobInput = CompactionInput & { cardConfig: Record<string, unknown>; formatting: unknown };

/** Compacts a table job: the worker reads the query and formatting from the app by job id, never the input. */
function compact({ cardConfig, formatting, ...input }: JobInput) {
  jest.mocked(fetchExportJobConfig).mockResolvedValue({ cardConfig, formatting });
  return handler(input);
}
const { cleanupChunks, compactChunks } = await import('./lib/compactor');
const { fetchRawTemporalClassificationByKey } = await import('./lib/s3-client');

const declaredSqlFormatting = {
  scope: { dashboardId: 'dashboard-1', cardId: 'card-1' },
  presentationExecutionSnapshot: {
    version: 1,
    reportContext: {
      calendar: { tz: 'UTC', weekStart: 1, anchor: 'now' },
      valueFormat: {
        locale: 'en-US',
        dateStyle: 'short',
        dateTime: { dateStyle: 'short', timeStyle: 'short' },
        defaultCurrency: 'USD',
      },
      preferenceSources: {
        calendar: { tz: 'system_default', weekStart: 'system_default' },
        valueFormat: {
          locale: 'system_default',
          dateStyle: 'system_default',
          dateTime: {
            dateStyle: 'system_default',
            timeStyle: 'system_default',
          },
          defaultCurrency: 'system_default',
        },
      },
    },
    resolvedFormats: [
      {
        scope: { dashboardId: 'dashboard-1', cardId: 'card-1' },
        target: { kind: 'column', columnKey: 'occurred_at' },
        format: {
          type: 'raw_temporal',
          locale: 'en-US',
          calendarTimezone: 'UTC',
          presentation: {
            mode: 'auto',
            styles: {
              dateStyle: 'short',
              dateTime: { dateStyle: 'short', timeStyle: 'short' },
            },
          },
        },
      },
    ],
  },
  timezone: 'UTC',
  delimiter: ',',
  csvEncoding: 'utf-8',
  includeHeaders: true,
  useFormattedValues: true,
  visibleColumns: ['occurred_at'],
};

function createRawTemporalChunk(
  chunkNumber: number,
  classification: 'empty' | 'invalid_only' | 'date' | 'wall_datetime' | 'instant',
  rowsProcessed = 10,
): ChunkResult {
  const paddedNumber = String(chunkNumber).padStart(3, '0');
  return {
    chunkId: `chunk-${chunkNumber}`,
    status: 'completed',
    rowsProcessed,
    s3Key: `${paddedNumber}.csv`,
    rawTemporalClassification: {
      version: 1,
      columns: { occurred_at: classification },
    },
    rawTemporalClassificationKey: `${paddedNumber}.raw-temporal.json`,
  };
}

function createDeclaredSqlInput(chunkResults: ChunkResult[]): JobInput {
  return {
    jobId: 'job-1',
    exportToken: 'token',
    cardConfig: {
      resultOwner: 'freeform',
      sql: 'select occurred_at from events',
      python: '',
    },
    formatting: declaredSqlFormatting,
    chunkResults,
  };
}

describe('compaction handler table totals', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.mocked(updateJobStatus).mockResolvedValue(undefined);
    jest.mocked(completeJob).mockResolvedValue(undefined);
    jest.mocked(cleanupChunks).mockResolvedValue(undefined);
    jest.mocked(compactChunks).mockResolvedValue({
      finalKey: 'exports/job-1/final/export.csv.gz',
      totalBytes: 100,
      artifactBytes: 40,
    });
    jest
      .mocked(fetchRawTemporalClassificationByKey)
      .mockReset();
  });

  it('appends one footer without changing the analytical row count', async () => {
    await compact({
      jobId: 'job-1',
      exportToken: 'token',
      cardConfig: {},
      tableTotalsRequest: {
        source: 'documentFlatTable',
        columns: [
          {
            fieldId: 'revenue-id',
            role: 'metric',
            behavior: 'overall',
          },
        ],
      },
      formatting: {
        scope: { dashboardId: 'dashboard-1', cardId: 'card-1' },
        presentationExecutionSnapshot: {
          version: 1,
          reportContext: {
            calendar: { tz: 'UTC', weekStart: 1, anchor: 'now' },
            valueFormat: {
              locale: 'en-US',
              dateStyle: 'short',
              dateTime: { dateStyle: 'short', timeStyle: 'short' },
              defaultCurrency: 'USD',
            },
            preferenceSources: {
              calendar: {
                tz: 'system_default',
                weekStart: 'system_default',
              },
              valueFormat: {
                locale: 'system_default',
                dateStyle: 'system_default',
                dateTime: {
                  dateStyle: 'system_default',
                  timeStyle: 'system_default',
                },
                defaultCurrency: 'system_default',
              },
            },
          },
          resolvedFormats: [
            {
              scope: { dashboardId: 'dashboard-1', cardId: 'card-1' },
              target: { kind: 'column', columnKey: 'revenue' },
              format: {
                type: 'currency',
                locale: 'en-US',
                currency: 'USD',
                minimumFractionDigits: 2,
                maximumFractionDigits: 2,
              },
            },
          ],
        },
        timezone: 'UTC',
        delimiter: ',',
        csvEncoding: 'utf-8',
        useFormattedValues: true,
        includeHeaders: true,
        visibleColumns: ['revenue'],
      },
      chunkResults: [
        {
          chunkId: 'chunk-1',
          status: 'completed',
          rowsProcessed: 10,
          s3Key: '001.csv',
          tableTotalsByColumnId: { revenue: 30 },
          tableTotalsMetadataKey: '001.totals.json',
        },
        {
          chunkId: 'chunk-2',
          status: 'completed',
          rowsProcessed: 20,
          s3Key: '002.csv',
        },
      ],
    });

    expect(fetchExportJobConfig).toHaveBeenCalledWith('job-1', expect.any(String), expect.any(String));
    expect(compactChunks).toHaveBeenCalledWith({
      jobId: 'job-1',
      chunkKeys: ['001.csv', '002.csv'],
      output: { format: 'csv', footer: '$30.00\r\n' },
    });
    expect(completeJob).toHaveBeenCalledWith(
      expect.objectContaining({ totalRows: 30 }),
    );
    expect(cleanupChunks).toHaveBeenCalledWith([
      '001.csv',
      '002.csv',
      '001.totals.json',
    ]);
  });

  it('stops before compacting when the job config cannot be read', async () => {
    jest.mocked(fetchExportJobConfig).mockRejectedValue(new Error('Export unavailable'));
    await expect(handler({ jobId: 'job-1', exportToken: 'token', chunkResults: [] })).rejects.toThrow('Export unavailable');
    expect(updateJobStatus).not.toHaveBeenCalled();
    expect(compactChunks).not.toHaveBeenCalled();
  });

  it('fails closed when any completed chunk lacks its durable object key', async () => {
    await expect(
      compact({
        jobId: 'job-1',
        exportToken: 'token',
        cardConfig: {},
        formatting: {},
        chunkResults: [
          {
            chunkId: 'chunk-1',
            status: 'completed',
            rowsProcessed: 10,
          },
        ],
      }),
    ).rejects.toThrow('Chunk result 0 is missing its S3 key');

    expect(compactChunks).not.toHaveBeenCalled();
    expect(completeJob).not.toHaveBeenCalled();
  });

  it('requires the totals map and sidecar on the same first chunk result', async () => {
    await expect(
      compact({
        jobId: 'job-1',
        exportToken: 'token',
        cardConfig: {},
        tableTotalsRequest: {
          source: 'documentFlatTable',
          columns: [
            {
              fieldId: 'revenue-id',
              role: 'metric',
              behavior: 'overall',
            },
          ],
        },
        formatting: {},
        chunkResults: [
          {
            chunkId: 'chunk-1',
            status: 'completed',
            rowsProcessed: 10,
            s3Key: '001.csv',
            tableTotalsByColumnId: { revenue: 30 },
          },
          {
            chunkId: 'chunk-2',
            status: 'completed',
            rowsProcessed: 20,
            s3Key: '002.csv',
            tableTotalsMetadataKey: '001.totals.json',
          },
        ],
      }),
    ).rejects.toThrow(
      'Table totals map and metadata sidecar must come from the same first chunk result',
    );

    expect(compactChunks).not.toHaveBeenCalled();
    expect(completeJob).not.toHaveBeenCalled();
  });

  it('compacts declared SQL chunks only after their classifications agree', async () => {
    jest
      .mocked(fetchRawTemporalClassificationByKey)
      .mockResolvedValueOnce({
        version: 1,
        columns: { occurred_at: 'empty' },
      })
      .mockResolvedValueOnce({
        version: 1,
        columns: { occurred_at: 'instant' },
      });

    await compact(
      createDeclaredSqlInput([
        createRawTemporalChunk(1, 'empty'),
        createRawTemporalChunk(2, 'instant', 20),
      ]),
    );

    expect(compactChunks).toHaveBeenCalled();
    expect(cleanupChunks).toHaveBeenCalledWith([
      '001.csv',
      '002.csv',
      '001.raw-temporal.json',
      '002.raw-temporal.json',
    ]);
  });

  it('aborts before compaction when declared SQL chunks disagree', async () => {
    jest
      .mocked(fetchRawTemporalClassificationByKey)
      .mockResolvedValueOnce({
        version: 1,
        columns: { occurred_at: 'date' },
      })
      .mockResolvedValueOnce({
        version: 1,
        columns: { occurred_at: 'instant' },
      });

    await expect(
      compact(
        createDeclaredSqlInput([
          createRawTemporalChunk(1, 'date'),
          createRawTemporalChunk(2, 'instant', 20),
        ]),
      ),
    ).rejects.toThrow('inconsistent semantics across export chunks');

    expect(compactChunks).not.toHaveBeenCalled();
    expect(completeJob).not.toHaveBeenCalled();
  });

  it('aborts before compaction when a durable classification sidecar is missing', async () => {
    jest
      .mocked(fetchRawTemporalClassificationByKey)
      .mockRejectedValue(new Error('NoSuchKey'));

    await expect(
      compact(
        createDeclaredSqlInput([createRawTemporalChunk(1, 'date')]),
      ),
    ).rejects.toThrow('NoSuchKey');

    expect(compactChunks).not.toHaveBeenCalled();
    expect(completeJob).not.toHaveBeenCalled();
  });

  it('aborts before compaction when durable classification evidence is malformed', async () => {
    jest
      .mocked(fetchRawTemporalClassificationByKey)
      .mockResolvedValue({ version: 1, columns: { occurred_at: 'wrong' } });

    await expect(
      compact(
        createDeclaredSqlInput([createRawTemporalChunk(1, 'date')]),
      ),
    ).rejects.toThrow();

    expect(compactChunks).not.toHaveBeenCalled();
    expect(completeJob).not.toHaveBeenCalled();
  });

  it('aborts before compaction when inline and durable classifications differ', async () => {
    jest
      .mocked(fetchRawTemporalClassificationByKey)
      .mockResolvedValue({
        version: 1,
        columns: { occurred_at: 'instant' },
      });

    await expect(
      compact(
        createDeclaredSqlInput([createRawTemporalChunk(1, 'date')]),
      ),
    ).rejects.toThrow('does not match its durable sidecar');

    expect(compactChunks).not.toHaveBeenCalled();
    expect(completeJob).not.toHaveBeenCalled();
  });
});
