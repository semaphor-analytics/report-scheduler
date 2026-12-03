import { jest } from '@jest/globals';
import {
  ExportQueryRejectedError,
  fetchChunkStatus,
  fetchExportJobConfig,
  queryData,
} from './api-client';

describe('queryData table totals projection', () => {
  beforeEach(() => {
    global.fetch = jest.fn<typeof fetch>().mockResolvedValue({
      ok: true,
      json: async () => ({ records: [] }),
    } as Response);
  });

  it('omits tableTotalsRequest from an ordinary chunk query', async () => {
    await queryData({
      url: 'https://app.example.com',
      token: 'token',
      queryPayload: { cardType: 'table', cardConfig: {} },
      chunkNumber: 2,
      chunkSize: 100,
    });

    const body = JSON.parse(
      String(jest.mocked(global.fetch).mock.calls[0][1]?.body),
    );
    expect(body).not.toHaveProperty('tableTotalsRequest');
  });

  it('forwards the governed request when supplied to the first chunk', async () => {
    const tableTotalsRequest = {
      source: 'documentFlatTable' as const,
      columns: [
        {
          fieldId: 'revenue-id',
          role: 'metric' as const,
          behavior: 'overall' as const,
        },
      ],
    };
    await queryData({
      url: 'https://app.example.com',
      token: 'token',
      queryPayload: { cardType: 'table', cardConfig: {} },
      chunkNumber: 1,
      chunkSize: 100,
      tableTotalsRequest,
    });

    const body = JSON.parse(
      String(jest.mocked(global.fetch).mock.calls[0][1]?.body),
    );
    expect(body.tableTotalsRequest).toEqual(tableTotalsRequest);
  });

  it('classifies an HTTP 400 query rejection as non-retryable', async () => {
    global.fetch = jest.fn<typeof fetch>().mockResolvedValue({
      ok: false,
      status: 400,
      text: async () => 'stable ordering is required',
    } as Response);

    await expect(
      queryData({
        url: 'https://app.example.com',
        token: 'token',
        queryPayload: { cardType: 'table', cardConfig: {} },
        chunkNumber: 1,
        chunkSize: 100,
      }),
    ).rejects.toMatchObject({
      name: 'ExportQueryRejectedError',
      retryable: false,
      message: 'Query failed (400): stable ordering is required',
    } satisfies Partial<ExportQueryRejectedError>);
  });

  // export-source-limit: what a failed query relays to MarkFailed.
  const appError = 'Failed to fetch ClickHouse data: HTTPDriver for https://h:443 received ClickHouse error code 241';
  const failQuery = (status: number, body: string, headers: Record<string, string> = {}) => {
    global.fetch = jest.fn<typeof fetch>().mockResolvedValue({
      ok: false,
      status,
      headers: new Headers(headers),
      text: async () => body,
    } as Response);
    return queryData({
      url: 'https://app.example.com',
      token: 'token',
      queryPayload: { cardType: 'table', cardConfig: {} },
      chunkNumber: 1,
      chunkSize: 100,
    });
  };
  const appBody = (details?: unknown) => JSON.stringify({
    error: appError,
    requestId: 'request-1',
    sql: `SELECT ${'t0.column_name, '.repeat(10_000)}1`,
    ...(details === undefined ? {} : { details }),
  });

  it('relays a source limit the data service named, retryable, without the SQL', async () => {
    const error = await failQuery(500, appBody({ detail: appError, code: 'SOURCE_LIMIT' })).catch((e) => e);
    expect(error).not.toBeInstanceOf(ExportQueryRejectedError);
    expect(error.name).toBe('Error');
    expect(JSON.parse(error.message)).toEqual({ error: appError, reason: 'source_limit', requestId: 'request-1' });
  });

  it("relays a source limit when the query route's time limit ran out", async () => {
    const body = 'An error occurred with your deployment\n\nFUNCTION_INVOCATION_TIMEOUT\n\niad1::abc\n';
    const error = await failQuery(504, body, { 'x-vercel-error': 'FUNCTION_INVOCATION_TIMEOUT' }).catch((e) => e);
    expect(error.name).toBe('Error');
    expect(JSON.parse(error.message)).toEqual({ error: body, reason: 'source_limit' });
  });

  it("keeps any other failure as today's message, with the app's error and request id but not the SQL", async () => {
    const error = await failQuery(503, appBody({ detail: 'Database error occurred: connection refused' })).catch((e) => e);
    expect(error.name).toBe('Error');
    expect(error.message).toBe(`Query failed (503): ${JSON.stringify({ error: appError, requestId: 'request-1' })}`);
  });

  it('keeps a rejected query small too', async () => {
    const error = await failQuery(400, appBody()).catch((e) => e);
    expect(error).toBeInstanceOf(ExportQueryRejectedError);
    expect(error.message).toBe(`Query failed (400): ${JSON.stringify({ error: appError, requestId: 'request-1' })}`);
  });

  it('cuts a long error to the 4,000 characters the app stores', async () => {
    const page = `<html>${'x'.repeat(50_000)}</html>`;
    const error = await failQuery(502, page).catch((e) => e);
    expect(error.message).toBe(`Query failed (502): ${page.slice(0, 4_000)}`);
  });

  it('keeps server failures retryable', async () => {
    global.fetch = jest.fn<typeof fetch>().mockResolvedValue({
      ok: false,
      status: 503,
      text: async () => 'temporarily unavailable',
    } as Response);

    await expect(
      queryData({
        url: 'https://app.example.com',
        token: 'token',
        queryPayload: { cardType: 'table', cardConfig: {} },
        chunkNumber: 1,
        chunkSize: 100,
      }),
    ).rejects.toMatchObject({
      name: 'Error',
      message: 'Query failed (503): temporarily unavailable',
    });
  });
});

describe('fetchChunkStatus', () => {
  it('returns null only for a missing chunk', async () => {
    global.fetch = jest.fn<typeof fetch>().mockResolvedValue({
      ok: false,
      status: 404,
    } as Response);

    await expect(
      fetchChunkStatus('missing', 'https://app.example.com', 'key'),
    ).resolves.toBeNull();
  });

  it('fails closed when chunk status is unavailable', async () => {
    global.fetch = jest.fn<typeof fetch>().mockResolvedValue({
      ok: false,
      status: 503,
      text: async () => 'unavailable',
    } as Response);

    await expect(
      fetchChunkStatus('chunk-1', 'https://app.example.com', 'key'),
    ).rejects.toThrow('Failed to fetch chunk status (503)');

    global.fetch = jest.fn<typeof fetch>().mockRejectedValue(
      new Error('network unavailable'),
    );
    await expect(
      fetchChunkStatus('chunk-1', 'https://app.example.com', 'key'),
    ).rejects.toThrow('network unavailable');
  });
});

describe('fetchExportJobConfig', () => {
  const respond = (status: number, body: unknown) => {
    global.fetch = jest.fn<typeof fetch>().mockResolvedValue({
      ok: status < 400, status,
      json: async () => body,
      text: async () => JSON.stringify(body),
    } as Response);
  };

  it('reads the query and formatting by job id with the worker key', async () => {
    respond(200, { cardConfig: { cardType: 'table' }, formatting: { fileFormat: 'xlsx' } });
    await expect(fetchExportJobConfig('job/1', 'https://app.example.com', 'key')).resolves.toEqual({
      cardConfig: { cardType: 'table' }, formatting: { fileFormat: 'xlsx' },
    });
    expect(jest.mocked(global.fetch)).toHaveBeenCalledWith(
      'https://app.example.com/api/v1/exports/internal/jobs/job%2F1/config',
      { headers: { 'X-API-Key': 'key' } },
    );
  });

  it('ends the export on a 4xx and leaves a 5xx retryable', async () => {
    respond(404, { error: 'Export unavailable' });
    await expect(fetchExportJobConfig('job-1', 'https://app.example.com', 'key')).rejects.toBeInstanceOf(ExportQueryRejectedError);
    respond(500, { error: 'Could not read the export job.' });
    const failure = await fetchExportJobConfig('job-1', 'https://app.example.com', 'key').catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(Error);
    expect(failure).not.toBeInstanceOf(ExportQueryRejectedError);
  });

  it('refuses a response without a query', async () => {
    respond(200, { formatting: {} });
    await expect(fetchExportJobConfig('job-1', 'https://app.example.com', 'key')).rejects.toThrow('missing cardConfig');
  });
});
