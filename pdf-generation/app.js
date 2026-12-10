import {
  GetObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { renderArtifact } from './lib/render-artifact.js';
import { imageCaptureErrorResponseFields } from './lib/image-capture.js';
import {
  CSV_CONTENT_TYPE,
  exportFileTraits,
} from './lib/generated/csv-file.js';
import {
  parseImageCaptureRequest,
  renderedFileTraits,
} from './lib/generated/rendered-file.js';
import { redactForLog } from './lib/log-redaction.js';
import { generatePdfFromData } from './lib/pdf-from-data-generator.js';
import { deliveryBlockingErrorResponseFields } from './lib/delivery-render-error.js';
import { parseStructuredFastPdfRequest } from './lib/fast-pdf-safety.js';
import { isStoredCsvRequest, parseStoredCsvRequest } from './lib/stored-csv.js';
import { assertPdfFileSize, assertPdfPageCap } from './lib/pdf-capacity.js';

// Initialize S3 client
const s3 = new S3Client({});

function sanitizeFilenameBase(name, fallback = 'Report') {
  const safe = String(name || fallback)
    .trim()
    .replace(/[^a-zA-Z0-9 _-]/g, '')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[-_]+|[-_]+$/g, '');
  return (safe || fallback).slice(0, 120);
}

function buildExportFilename(name, extension) {
  const base = sanitizeFilenameBase(name, 'Report');
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  return `${base}-${stamp}.${extension}`;
}

function sanitizeTagValue(value) {
  if (!value) return '';
  return String(value).replace(/[^a-zA-Z0-9\s+\-=._:/@]/g, '_');
}

function buildTaggingString(tags) {
  const sanitizedTags = {};
  for (const [key, value] of Object.entries(tags || {})) {
    if (value !== undefined && value !== null && value !== '') {
      if (key === 'recipients') {
        continue;
      }
      sanitizedTags[key] = sanitizeTagValue(value);
    }
  }
  return Object.entries(sanitizedTags)
    .map(
      ([key, value]) =>
        `${encodeURIComponent(key)}=${encodeURIComponent(value)}`
    )
    .join('&');
}

async function uploadArtifactToS3({
  fileBuffer,
  contentType,
  fileExtension,
  reportTitle,
  extraTags = {},
}) {
  const bucketName = process.env.S3_BUCKET_NAME;
  if (!bucketName) {
    throw new Error('S3_BUCKET_NAME environment variable is not set');
  }

  const outputFilename = buildExportFilename(reportTitle, fileExtension);
  const fileKey = `pdfs/${outputFilename}`;
  const tagging = buildTaggingString(extraTags);

  const uploadParams = {
    Bucket: bucketName,
    Key: fileKey,
    Body: fileBuffer,
    ContentType: contentType,
    ACL: 'private',
  };

  if (tagging) {
    uploadParams.Tagging = tagging;
  }

  await s3.send(new PutObjectCommand(uploadParams));

  const presignedUrl = await getSignedUrl(
    s3,
    new GetObjectCommand({
      Bucket: bucketName,
      Key: fileKey,
      ResponseContentDisposition: `attachment; filename="${outputFilename}"`,
    }),
    { expiresIn: 60 * 60 }
  );

  return {
    bucketName,
    fileKey,
    outputFilename,
    presignedUrl,
    sizeBytes: Buffer.isBuffer(fileBuffer)
      ? fileBuffer.length
      : Buffer.byteLength(fileBuffer || ''),
  };
}

/**
 * Store a finished CSV (card data attachments CD-D10): the app built the file
 * from the card's one query; this only uploads it under `pdfs/`, where report
 * delivery reads files, and returns its link.
 */
async function handleStoredCsvRequest(event) {
  try {
    const { reportTitle, fileBuffer } = parseStoredCsvRequest(event.body, event.isBase64Encoded);
    const uploaded = await uploadArtifactToS3({
      fileBuffer,
      contentType: CSV_CONTENT_TYPE,
      fileExtension: exportFileTraits('csv').extension,
      reportTitle,
    });
    console.log('Stored CSV uploaded:', uploaded.fileKey, uploaded.sizeBytes);
    return {
      statusCode: 200,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        url: uploaded.presignedUrl,
        s3Bucket: uploaded.bucketName,
        s3Key: uploaded.fileKey,
        contentType: CSV_CONTENT_TYPE,
        sizeBytes: uploaded.sizeBytes,
      }),
    };
  } catch (error) {
    console.error('Stored CSV error:', redactForLog(error));
    return {
      statusCode: Number.isInteger(error?.statusCode) ? error.statusCode : 500,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: error.message || 'Internal server error', error: error.message }),
    };
  }
}

/**
 * Handle data-direct POST requests (fast path)
 * Receives pre-organized table structure and generates PDF without URL rendering
 */
async function handleDataDirectRequest(event) {
  try {
    const { payload, requestBytes, rowCount } =
      parseStructuredFastPdfRequest(event);
    console.log('Data-direct payload received:', {
      cardType: payload.cardType,
      reportTitle: payload.reportTitle,
      requestBytes,
      rows: rowCount,
    });

    // Validate payload
    if (!payload.cardType || !payload.tableStructure || !payload.reportTitle) {
      throw new Error('Missing required fields: cardType, tableStructure, reportTitle');
    }

    // Normalize defaults expected by generator
    payload.pageSize = payload.pageSize || 'Letter';
    payload.orientation = payload.orientation || 'portrait';
    payload.timezone = payload.timezone || 'UTC';
    payload.filterLine = payload.filterLine || '';
    payload.wideTableStrategy = payload.wideTableStrategy || 'auto';
    let generatedPageCount = 0;
    const options = {
      isLambda: true,
      wideTableStrategy: payload.wideTableStrategy,
      validatePreparedPdf: async preparedPdf => {
        generatedPageCount = await assertPdfPageCap(preparedPdf);
      },
    };

    console.log('Generating PDF from data with options:', options);

    // Generate PDF from data
    let pdfBuffer = await generatePdfFromData(payload, options);
    const layoutApplied = pdfBuffer?.layoutApplied || null;

    const outputBytes = assertPdfFileSize(pdfBuffer);

    console.log('PDF generated successfully:', {
      generatedPageCount,
      outputBytes,
    });

    // Upload to S3
    const bucketName = process.env.S3_BUCKET_NAME;
    if (!bucketName) {
      throw new Error('S3_BUCKET_NAME environment variable is not set');
    }

    const outputFilename = buildExportFilename(payload.reportTitle, 'pdf');
    const fileKey = `pdfs/${outputFilename}`;
    console.log('Uploading to S3:', fileKey);

    const uploadParams = {
      Bucket: bucketName,
      Key: fileKey,
      Body: pdfBuffer,
      ContentType: renderedFileTraits('pdf').contentType,
      ACL: 'private',
    };

    await s3.send(new PutObjectCommand(uploadParams));
    console.log('PDF uploaded to S3:', `${bucketName}/${fileKey}`);

    // Generate presigned URL
    const presignedUrl = await getSignedUrl(
      s3,
      new GetObjectCommand({
        Bucket: bucketName,
        Key: fileKey,
        ResponseContentDisposition: `attachment; filename="${outputFilename}"`,
      }),
      { expiresIn: 60 * 60 }
    );

    console.log('Returning presigned URL');
    return {
      statusCode: 200,
      headers: {
        'Content-Type': 'application/json',
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
      },
      body: JSON.stringify({
        url: presignedUrl,
        layoutApplied,
        s3Bucket: bucketName,
        s3Key: fileKey,
        contentType: renderedFileTraits('pdf').contentType,
        sizeBytes: outputBytes,
      }),
    };
  } catch (error) {
    console.error('Data-direct PDF generation error:', redactForLog(error));
    return {
      statusCode:
        Number.isInteger(error?.statusCode)
          ? error.statusCode
          : error.message?.includes('invalid')
            ? 400
            : 500,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        message: error.message || 'Internal server error',
        error: error.message,
        ...deliveryBlockingErrorResponseFields(error),
      }),
    };
  }
}

export const handler = async (event) => {
  try {
    // Check if this is a data-direct POST request (fast path)
    // Lambda Function URLs use requestContext.http.method, not httpMethod
    const method = event.requestContext?.http?.method || event.httpMethod;

    console.log('Lambda invocation - Method:', method, 'Has body:', !!event.body);

    // A CSV the app wrote from a card's one query: stored, never rendered
    // (card data attachments CD-D10).
    if (event.body && method === 'POST' && isStoredCsvRequest(event.queryStringParameters)) {
      return await handleStoredCsvRequest(event);
    }

    // A custom visual's checks: rendered in the viewers' sandbox and audited,
    // nothing stored (custom visuals Plan 1, Phase 4).
    // Loaded on use, so its bundle can never stop the other modes from loading.
    if (event.body && method === 'POST' && event?.queryStringParameters?.pdfMode === 'extension-check') {
      const { handleExtensionCheckRequest } = await import('./lib/modes/extension-check.js');
      return await handleExtensionCheckRequest(event);
    }

    if (event.body && method === 'POST') {
      console.log('Detected data-direct POST request (fast path)');
      return await handleDataDirectRequest(event);
    }

    // Traditional URL-based request
    console.log('Using traditional URL-based PDF generation');

    // Extract parameters from query string
    const url = event?.queryStringParameters?.url;
    const email = event?.queryStringParameters?.email;
    const format = event?.queryStringParameters?.format || 'pdf';

    if (email) {
      return {
        statusCode: 400,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message:
            'Direct email query params are no longer supported by GeneratePdfFunction',
          error:
            'Use an EmailSenderFunction direct action payload such as send_consolidated.',
        }),
      };
    }

    // Parse attachment metadata if provided
    let attachmentMetadata = {};
    const attachmentMetadataRaw =
      event?.queryStringParameters?.attachmentMetadata;
    if (attachmentMetadataRaw) {
      try {
        attachmentMetadata = JSON.parse(attachmentMetadataRaw);
        console.log('Parsed attachmentMetadata:', attachmentMetadata);
      } catch (e) {
        console.error('Error parsing attachmentMetadata:', e);
        attachmentMetadata = {};
      }
    }

    // Url
    console.log('Url:', redactForLog(url));

    // Parse reportParams if provided
    let reportParams = {};
    const reportParamsRaw = event?.queryStringParameters?.reportParams;
    console.log('Raw reportParams received:', reportParamsRaw);

    if (reportParamsRaw) {
      try {
        reportParams = JSON.parse(reportParamsRaw);
        console.log('Parsed reportParams successfully:', reportParams);
      } catch (e) {
        console.error('Error parsing reportParams:', e);
        console.error('Raw value was:', reportParamsRaw);
        reportParams = {};
      }
    } else {
      console.log('No reportParams provided in query parameters');
    }

    const tableMode = event?.queryStringParameters?.tableMode === 'true';
    const pdfMode =
      event?.queryStringParameters?.pdfMode || reportParams?.pdfMode || '';
    // Detect if this is a single visual export (URL contains /visual/) unless explicitly in table mode
    // Visual exports support pageSize and orientation settings
    const isVisualExport =
      url ? url.includes('/visual/') && !tableMode && pdfMode !== 'document' : false;

    // Parse watermark settings
    const watermarkEnabled =
      event?.queryStringParameters?.watermarkEnabled === 'true';
    const watermarkText = event?.queryStringParameters?.watermarkText || '';

    // Parse header logo URL (for visual-view.tsx rendering)
    const headerLogoUrl = event?.queryStringParameters?.headerLogoUrl || '';

    // Parse expanded state for custom components (if provided)
    const expandedState = event?.queryStringParameters?.expandedState || null;

    // Generation options
    const options = {
      isLambda: true,
      tableMode: tableMode,
      // A Briefing render (report attachment delivery RA-D11): markers are
      // checked before the page is replaced, and the table ceilings apply.
      deliveryStrict: event?.queryStringParameters?.deliveryStrict === 'true',
      // Which kind of attachment a delivery render is: a card is refused when
      // it never becomes ready, a dashboard prints as it is (RA-D11).
      deliveryAttachment: event?.queryStringParameters?.deliveryAttachment || undefined,
      pdfMode: pdfMode,
      documentSheetId:
        event?.queryStringParameters?.documentSheetId ||
        reportParams?.documentSheetId,
      pageSize: event?.queryStringParameters?.pageSize || 'A4',
      orientation: event?.queryStringParameters?.orientation || 'portrait',
      wideTableStrategy: event?.queryStringParameters?.wideTableStrategy || 'auto',
      password: event?.queryStringParameters?.password,
      reportTitle:
        attachmentMetadata?.name ||
        event?.queryStringParameters?.reportTitle ||
        'Report',
      filterLine: event?.queryStringParameters?.filterLine || '',
      timezone: event?.queryStringParameters?.timezone || 'UTC',
      debug: false,
      reportParams: reportParams,
      format: format,
      isVisualExport: isVisualExport,
      watermarkEnabled: watermarkEnabled,
      watermarkText: watermarkText,
      expandedState: expandedState,
      // A PNG's size, parsed and clamped here again (PNG exports PN-SI-2).
      image:
        format === 'png'
          ? parseImageCaptureRequest(event?.queryStringParameters ?? {})
          : undefined,
    };

    console.log(
      'Lambda handler - Format:',
      format,
      'IsVisualExport:',
      isVisualExport,
      'PdfMode:',
      pdfMode || 'default'
    );
    if (isVisualExport) {
      console.log('  Visual export - PageSize:', options.pageSize, 'Orientation:', options.orientation);
    }
    if (watermarkEnabled) {
      console.log('  Watermark enabled:', watermarkText);
    }
    if (headerLogoUrl) {
      console.log('  Header logo URL provided');
    }
    if (expandedState) {
      console.log('  Expanded state provided for custom components');
    }
    if (attachmentMetadata?.name) {
      console.log(
        'Processing attachment:',
        attachmentMetadata.name,
        `(${attachmentMetadata.attachmentIndex + 1}/${
          attachmentMetadata.totalAttachments
        })`
      );
    }

    // Append headerLogoUrl to view URL if provided (visual-view.tsx reads from searchParams)
    let targetUrl = url;
    if (headerLogoUrl) {
      try {
        const urlObj = new URL(url);
        urlObj.searchParams.set('headerLogoUrl', headerLogoUrl);
        targetUrl = urlObj.toString();
        console.log('  URL updated with headerLogoUrl');
      } catch (e) {
        console.error('Error adding headerLogoUrl to URL:', redactForLog(e));
      }
    }

    // Generate file based on format: one switch for every renderer request.
    const { fileBuffer, contentType, fileExtension, layoutApplied } =
      await renderArtifact({ format, targetUrl, options });

    // Every render (downloads, Briefings, automations) goes under pdfs/.
    const uploaded = await uploadArtifactToS3({
      fileBuffer,
      contentType,
      fileExtension,
      reportTitle: attachmentMetadata?.name || options.reportTitle || 'Report',
    });
    console.log('S3 upload:', uploaded.fileKey, '- Format:', format);

    console.log('Returning presigned URL.');
    return {
      statusCode: 200,
      headers: {
        'Content-Type': 'application/json',
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
      },
      body: JSON.stringify({
        url: uploaded.presignedUrl,
        s3Bucket: uploaded.bucketName,
        s3Key: uploaded.fileKey,
        attachmentName: attachmentMetadata?.name || options.reportTitle || 'Report',
        format: fileExtension,
        sizeBytes: uploaded.sizeBytes,
        ...(layoutApplied ? { layoutApplied } : {}),
      }),
    };
  } catch (error) {
    console.error('Lambda Handler Error:', redactForLog(error));
    return {
      statusCode:
        typeof error?.statusCode === 'number'
          ? error.statusCode
          : error.message?.includes('invalid') ? 400 : 500,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        message: error.message || 'Internal server error',
        error: error.message,
        ...deliveryBlockingErrorResponseFields(error),
        ...imageCaptureErrorResponseFields(error),
      }),
    };
  }
};
