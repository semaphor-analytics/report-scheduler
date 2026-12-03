/**
 * API client for communicating with semaphor-app
 */

import type {
  CardConfig,
  QueryResponse,
  ChunkStatusResponse,
} from '../types';
import type { FlatTableExportTotalsRequest } from 'react-semaphor/format-utils';

interface QueryDataParams {
  url: string;
  token: string;
  queryPayload: CardConfig;
  chunkNumber: number;
  chunkSize: number;
  tableTotalsRequest?: FlatTableExportTotalsRequest;
}

/**
 * A query request the app rejected as invalid. Repeating the same export chunk
 * cannot make an HTTP 400 succeed, so both local orchestration and Step
 * Functions must fail it without retrying.
 */
export class ExportQueryRejectedError extends Error {
  readonly retryable = false;

  constructor(message: string) {
    super(message);
    this.name = 'ExportQueryRejectedError';
  }
}

/**
 * Query data from semaphor-app for a specific chunk.
 * Uses the export token which carries all security policies (CLS/RCLS/TLS).
 */
export async function queryData(params: QueryDataParams): Promise<QueryResponse> {
  const {
    url,
    token,
    queryPayload,
    chunkNumber,
    chunkSize,
    tableTotalsRequest,
  } = params;

  const response = await fetch(`${url}/api/v1/query`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      ...queryPayload,
      exportMode: true,
      exportType: 'chunked',
      pagination: {
        page: chunkNumber,
        pageSize: chunkSize,
      },
      ...(tableTotalsRequest ? { tableTotalsRequest } : {}),
    }),
  });

  if (!response.ok) {
    const errorText = await response.text();
    const message = `Query failed (${response.status}): ${errorText}`;
    if (response.status === 400) {
      throw new ExportQueryRejectedError(message);
    }
    throw new Error(message);
  }

  return response.json() as Promise<QueryResponse>;
}

/**
 * The export's query and formatting, read from the app by job id
 * (`GET /api/v1/exports/internal/jobs/[jobId]/config`). They never ride in
 * the Step Functions input, which AWS caps at 256 KB. A 4xx (job gone,
 * expired, or unreadable) ends the export without retries.
 */
export async function fetchExportJobConfig(
  jobId: string,
  url: string,
  apiKey: string,
): Promise<{ cardConfig: CardConfig; formatting: unknown }> {
  const response = await fetch(
    `${url}/api/v1/exports/internal/jobs/${encodeURIComponent(jobId)}/config`,
    { headers: { 'X-API-Key': apiKey } },
  );
  if (!response.ok) {
    const message = `Failed to read export job config (${response.status}): ${await response.text()}`;
    if (response.status >= 400 && response.status < 500) throw new ExportQueryRejectedError(message);
    throw new Error(message);
  }
  const body: unknown = await response.json();
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('Invalid export job config response.');
  const { cardConfig, formatting } = body as Record<string, unknown>;
  if (!cardConfig || typeof cardConfig !== 'object' || Array.isArray(cardConfig)) {
    throw new Error('Export job config response is missing cardConfig.');
  }
  return { cardConfig: cardConfig as CardConfig, formatting };
}

/**
 * Fetch chunk status for idempotency check.
 * Returns null only when the chunk does not exist. Availability and server
 * failures remain errors so callers cannot confuse unknown state with an
 * unfinished chunk.
 */
export async function fetchChunkStatus(
  chunkId: string,
  url: string,
  apiKey: string
): Promise<ChunkStatusResponse | null> {
  const response = await fetch(
    `${url}/api/v1/exports/internal/chunks/${chunkId}`,
    {
      headers: { 'X-API-Key': apiKey },
    }
  );

  if (response.status === 404) {
    return null;
  }
  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(
      `Failed to fetch chunk status (${response.status}): ${errorText}`,
    );
  }
  return response.json() as Promise<ChunkStatusResponse>;
}

interface UpdateChunkParams {
  chunkId: string;
  url: string;
  apiKey: string;
  status: 'processing' | 'completed' | 'failed';
  rowCount?: number;
  s3Key?: string;
  error?: string;
}

/**
 * Update chunk status in semaphor-app.
 * Called after processing to mark chunk as completed or failed.
 */
export async function updateChunkStatus(params: UpdateChunkParams): Promise<void> {
  const { chunkId, url, apiKey, status, rowCount, s3Key, error } = params;

  const body: Record<string, unknown> = { status };
  if (rowCount !== undefined) body.rowCount = rowCount;
  if (s3Key) body.s3Key = s3Key;
  if (error) body.error = error;

  const response = await fetch(
    `${url}/api/v1/exports/internal/chunks/${chunkId}`,
    {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        'X-API-Key': apiKey,
      },
      body: JSON.stringify(body),
    }
  );

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`Failed to update chunk status (${response.status}): ${errorText}`);
  }
}
