import { jest } from '@jest/globals';
import { completeJob, ExportQueryRejectedError, fetchExportJobConfig, updateJobStatus } from './api-client';

const originalFetch = global.fetch;
beforeEach(() => { global.fetch = jest.fn<typeof fetch>(); });
afterEach(() => { global.fetch = originalFetch; });

it.each([400, 403, 503])('preserves bounded Matrix errors at HTTP %s for both callbacks', async status => {
  for (const action of [updateJobStatus, completeJob]) {
    const message = 'Export deadline exceeded. Narrow the export and retry.';
    jest.mocked(global.fetch).mockResolvedValue({ ok: false, status, json: async () => ({ error: message }) } as Response);
    const error = await action({ jobId: 'job', url: 'https://example.test', apiKey: 'key', status: 'compacting',
      fileKey: 'key', fileSize: 1, totalRows: 1, rejectClientErrors: true }).catch(error => error);
    expect(error.message).toBe(message);
    expect(error.retryable).toBe(status < 500 ? false : undefined);
  }
});

it.each([null, {}, { error: '' }, { error: 1 }, { error: 'x'.repeat(4097) }])('uses a safe fallback for malformed Matrix errors', async body => {
  jest.mocked(global.fetch).mockResolvedValue({ ok: false, status: 403, json: async () => body } as Response);
  await expect(updateJobStatus({ jobId: 'job', url: '', apiKey: '', status: 'compacting', rejectClientErrors: true }))
    .rejects.toMatchObject({ message: 'Failed to update job status (403).', retryable: false });
});

it('preserves ordinary callback status/error handling', async () => {
  jest.mocked(global.fetch).mockResolvedValue({ ok: false, status: 400, text: async () => 'ordinary error' } as Response);
  const error = await completeJob({ jobId: 'job', url: '', apiKey: '', fileKey: 'key', fileSize: 1, totalRows: 1 }).catch(error => error);
  expect(error.message).toBe('Failed to complete job (400): ordinary error');
  expect(error.retryable).toBeUndefined();
});

describe('fetchExportJobConfig', () => {
  const respond = (status: number, body: unknown) => {
    global.fetch = jest.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify(body), { status }));
  };

  it('reads the query and formatting by job id with the worker key', async () => {
    respond(200, { cardConfig: { cardType: 'table' }, formatting: { fileFormat: 'csv' } });
    await expect(fetchExportJobConfig('job-1', 'https://app.example.com', 'key')).resolves.toEqual({
      cardConfig: { cardType: 'table' }, formatting: { fileFormat: 'csv' },
    });
    expect(jest.mocked(global.fetch)).toHaveBeenCalledWith(
      'https://app.example.com/api/v1/exports/internal/jobs/job-1/config',
      { headers: { 'X-API-Key': 'key' } },
    );
  });

  it('ends the export on a 4xx and leaves a 5xx retryable', async () => {
    respond(404, { error: 'Export unavailable' });
    await expect(fetchExportJobConfig('job-1', 'https://app.example.com', 'key')).rejects.toBeInstanceOf(ExportQueryRejectedError);
    respond(503, { error: 'busy' });
    const failure = await fetchExportJobConfig('job-1', 'https://app.example.com', 'key').catch((error: unknown) => error);
    expect(failure).not.toBeInstanceOf(ExportQueryRejectedError);
  });
});
