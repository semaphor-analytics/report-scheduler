const {
  encodeRfc2047Header,
  stripHeaderLineBreaks,
} = require('./envelope');

/**
 * Fallback only; the producer's content type wins. CSV and Excel match
 * react-semaphor `exportFileTraits(format).contentType`.
 */
const ATTACHMENT_CONTENT_TYPES = {
  csv: 'text/csv; charset=utf-8',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
};

function getAttachmentContentType(fileFormat) {
  return ATTACHMENT_CONTENT_TYPES[fileFormat] ?? 'application/pdf';
}

function getAttachmentFilename(attachmentName, fileFormat) {
  const currentDate = new Date().toLocaleDateString('en-US', {
    month: 'long',
    day: 'numeric',
    year: 'numeric',
  });

  return `${attachmentName}_${currentDate}.${fileFormat}`;
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function escapeAttribute(value) {
  return escapeHtml(value).replace(/`/g, '&#96;');
}

function isFullHtmlDocument(html) {
  return /<html[\s>]/i.test(String(html || ''));
}

// Warm ledger + hairline card layout (shared across unbranded & Brand Studio
// emails). Every email sits on a warm paper canvas (#f6f5f1) inside one
// centered 640px column with 14px fluid horizontal gutters, raised white cards
// (#ffffff, 1px solid #e3dfd3, 6px radius), crisp 14px body copy, and a quiet
// tinted utility footer card (#faf9f6). No top accent stripes or oversized
// mobile font jumps; works cleanly even in clients that strip <style> blocks.
//
// Font-family inner quotes use HTML entities — embedding raw double quotes
// inside a double-quoted style attribute corrupts the attribute and Gmail
// drops the whole `style`.
//
// KEEP IN SYNC: semaphor-app/src/lib/email-branding/email-template.ts is a
// TypeScript copy of wrapEmailHtml, the escape helpers, the insertion helpers,
// and the branded renderer, so the Brand Studio preview shows byte-for-byte
// what this Lambda sends. Both repositories commit the same golden fixture
// (test-fixtures/branded-plain-sample.json here) and fail their tests when
// either copy drifts. Change both in the same change set.
const EMAIL_FONT =
  '&quot;Open Sans&quot;, -apple-system, BlinkMacSystemFont, &quot;Segoe UI&quot;, Roboto, &quot;Helvetica Neue&quot;, Arial, sans-serif';
const EMAIL_CANVAS_BG = '#f6f5f1';
const EMAIL_CARD_BG = '#ffffff';
const EMAIL_UTILITY_BG = '#faf9f6';
const EMAIL_CARD_BORDER = '#e3dfd3';
const EMAIL_HAIRLINE = '#efece4';
const EMAIL_UTILITY_HAIRLINE = '#e7e4db';
const EMAIL_INK = '#16150f';
const EMAIL_BODY_TEXT = '#27272a';
const EMAIL_MUTED = '#71717a';
const EMAIL_LINK = '#1a6ef4';
const EMAIL_SHELL_CARD_MARKER =
  '<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" class="email-card"';
const EMAIL_SHELL_CLOSE_MARKER =
  '</td></tr></table></td></tr></table></body></html>';

const EMAIL_RESPONSIVE_STYLE = [
  '<style>',
  '@media screen and (max-width: 600px) {',
  '  .email-gutter { padding: 14px 10px !important; }',
  '  .email-content { padding: 16px 16px !important; }',
  '  .email-brand-cell { padding-left: 16px !important; padding-right: 16px !important; }',
  '  .briefing-col-hide-mobile { display: none !important; }',
  '  .briefing-table-scroll { margin: 12px 0 !important; }',
  '  .email-kpi-tile { display: block !important; width: 100% !important; box-sizing: border-box !important; margin-bottom: 8px !important; }',
  '}',
  '</style>',
].join('');

function contrastTextColor(hexColor) {
  const match = /^#([0-9a-fA-F]{6})$/u.exec(String(hexColor || ''));
  if (!match) {
    return '#ffffff';
  }
  const hex = match[1];
  const channels = [
    parseInt(hex.slice(0, 2), 16),
    parseInt(hex.slice(2, 4), 16),
    parseInt(hex.slice(4, 6), 16),
  ].map((channel) => {
    const s = channel / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  });
  const luminance = 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
  return luminance > 0.42 ? EMAIL_INK : '#ffffff';
}

function resolveDownloadFormatBadge(item) {
  const explicit = String(item?.format || '').trim();
  if (explicit) {
    return explicit.toUpperCase();
  }
  const name = String(item?.name || '').trim();
  const extMatch = /\.([a-zA-Z0-9]{2,5})$/u.exec(name);
  return extMatch ? extMatch[1].toUpperCase() : '';
}

function wrapEmailHtml(innerHtml, _layout = 'digest') {
  const content = String(innerHtml || '');

  if (isFullHtmlDocument(content)) {
    return content;
  }

  return [
    '<!doctype html>',
    '<html>',
    '<head>',
    '<meta charset="UTF-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1.0">',
    '<meta name="x-apple-disable-message-reformatting">',
    EMAIL_RESPONSIVE_STYLE,
    '</head>',
    `<body style="margin: 0; padding: 0; background-color: ${EMAIL_CANVAS_BG}; color: ${EMAIL_INK}; -webkit-text-size-adjust: 100%; text-size-adjust: 100%;">`,
    `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="width: 100%; border-collapse: collapse; background-color: ${EMAIL_CANVAS_BG};">`,
    '<tr>',
    '<td class="email-gutter" align="center" style="padding: 18px 14px;">',
    '<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="width: 100%; max-width: 640px; border-collapse: collapse;">',
    '<tr>',
    '<td align="left" style="padding: 0;">',
    `${EMAIL_SHELL_CARD_MARKER} style="width: 100%; border-collapse: separate; border: 1px solid ${EMAIL_CARD_BORDER}; border-radius: 6px; background-color: ${EMAIL_CARD_BG};">`,
    '<tr>',
    `<td class="email-content" align="left" style="padding: 18px 20px; font-family: ${EMAIL_FONT}; font-size: 14px; line-height: 1.55; color: ${EMAIL_BODY_TEXT};">`,
    content,
    '</td>',
    '</tr>',
    '</table>',
    EMAIL_SHELL_CLOSE_MARKER,
  ].join('');
}

function appendHtmlBeforeBodyClose(html, addition) {
  const document = String(html || '');
  const fragment = String(addition || '');

  if (!fragment) {
    return document;
  }

  if (!isFullHtmlDocument(document)) {
    return `${document}${fragment}`;
  }

  if (/<\/body>/i.test(document)) {
    return document.replace(/<\/body>/i, `${fragment}</body>`);
  }

  return document.replace(/<\/html>/i, `${fragment}</html>`);
}

function buildBaseEmailBodies({
  emailMessage = null,
  emailTextMessage = null,
  emailHtmlMessage = null,
  dashboardLink,
  companyName = 'Semaphor',
  supportEmail = 'support@semaphor.cloud',
  downloadLinks = [],
  emailLayout = 'digest',
}) {
  const hasLinks = Array.isArray(downloadLinks) && downloadLinks.length > 0;

  const linksText = hasLinks
    ? [
        '',
        'Download links:',
        ...downloadLinks.map(
          (item) =>
            `- ${item.name || 'Report'}${item.url ? `: ${item.url}` : ''}`
        ),
      ].join('\n')
    : '';

  const linksHtml = hasLinks
    ? [
        `<div style="margin-top: 16px; padding-top: 14px; border-top: 1px solid ${EMAIL_HAIRLINE};">`,
        `<div style="font-size: 11px; line-height: 1.4; letter-spacing: 0.08em; text-transform: uppercase; color: ${EMAIL_MUTED}; font-weight: 700; margin-bottom: 4px;">Download links</div>`,
        `<div style="font-size: 12px; line-height: 1.45; color: ${EMAIL_MUTED}; margin-bottom: 8px;">Files exceeded the email attachment limit and are available for direct download below.</div>`,
        '<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="width: 100%; border-collapse: collapse; font-size: 13px;">',
        ...downloadLinks.map((item, index) => {
          const label = escapeHtml(item.name || 'Report');
          const href = escapeAttribute(item.url || '#');
          const format = resolveDownloadFormatBadge(item);
          const badge = format
            ? `<span style="display: inline-block; background-color: #f4f4f5; border: 1px solid #e4e4e7; border-radius: 4px; padding: 1px 6px; font-size: 10px; font-weight: 700; color: #52525b; letter-spacing: 0.04em; margin-right: 8px; vertical-align: middle;">${escapeHtml(format)}</span>`
            : '';
          const isLast = index === downloadLinks.length - 1;
          const rowBorder = isLast ? '' : ` border-bottom: 1px solid ${EMAIL_HAIRLINE};`;
          const cellPadding = isLast ? '8px 0 2px' : '8px 0';
          return [
            `<tr style="${rowBorder.trim()}">`,
            `<td style="padding: ${cellPadding}; vertical-align: middle;">${badge}<span style="font-weight: 600; color: ${EMAIL_INK}; vertical-align: middle;">${label}</span></td>`,
            `<td align="right" style="padding: ${cellPadding}; vertical-align: middle; white-space: nowrap;"><a href="${href}" style="font-size: 12.5px; font-weight: 600; color: ${EMAIL_LINK}; text-decoration: none;">Download &rarr;</a></td>`,
            '</tr>',
          ].join('');
        }),
        '</table>',
        '</div>',
      ].join('')
    : '';

  if (emailHtmlMessage) {
    const textMessage = emailTextMessage || emailMessage || '';
    const htmlMessage = appendHtmlBeforeBodyClose(emailHtmlMessage, linksHtml);
    return {
      textBody: `${textMessage}${linksText}`,
      htmlBody: wrapEmailHtml(htmlMessage, emailLayout),
    };
  }

  if (emailMessage) {
    const textMessage = emailTextMessage || emailMessage;
    const escapedMessage = escapeHtml(textMessage).replace(/\n/g, '<br>');
    return {
      textBody: `${textMessage}${linksText}`,
      htmlBody: wrapEmailHtml(
        `<div style="font-size: 14px; line-height: 1.55; color: ${EMAIL_BODY_TEXT};">${escapedMessage}</div>${linksHtml}`,
        emailLayout
      ),
    };
  }

  const safeCompanyName = escapeHtml(companyName);
  const safeDashboardLink = escapeAttribute(dashboardLink || '#');
  const safeSupportEmail = escapeAttribute(supportEmail);
  const safeSupportEmailText = escapeHtml(supportEmail);

  return {
    textBody: [
      'Hello,',
      '',
      `Attached is your scheduled report from ${companyName}.`,
      '',
      `View your dashboard online: ${dashboardLink}`,
      '',
      `This is an automated email from a no-reply address. If you have any questions, please contact ${supportEmail}.`,
      ...(hasLinks ? [linksText] : []),
      '',
      'Cheers,',
      `${companyName} Team`,
      '',
    ].join('\n'),
    htmlBody: wrapEmailHtml(
      [
        `<p style="font-size: 14px; line-height: 1.55; margin: 0 0 12px; color: ${EMAIL_BODY_TEXT};">Hello,</p>`,
        `<p style="font-size: 14px; line-height: 1.55; margin: 0 0 12px; color: ${EMAIL_BODY_TEXT};">Attached is your scheduled report from ${safeCompanyName}.</p>`,
        `<p style="font-size: 14px; line-height: 1.55; margin: 0 0 12px; color: ${EMAIL_BODY_TEXT};"><a href="${safeDashboardLink}" style="color: ${EMAIL_LINK}; text-decoration: none; font-weight: 500;">View your dashboard online &rarr;</a></p>`,
        `<p style="font-size: 14px; line-height: 1.55; margin: 0 0 12px; color: ${EMAIL_BODY_TEXT};">This is an automated email from a no-reply address. If you have any questions, please contact <a href="mailto:${safeSupportEmail}" style="color: ${EMAIL_LINK}; text-decoration: none;">${safeSupportEmailText}</a>.</p>`,
        linksHtml,
        `<p style="font-size: 14px; line-height: 1.55; margin: 14px 0 0; color: ${EMAIL_BODY_TEXT};">Cheers,<br>${safeCompanyName} Team</p>`,
      ].join(''),
      emailLayout
    ),
  };
}

function insertHtmlAfterBodyOpen(html, addition) {
  const document = String(html || '');
  const fragment = String(addition || '');

  if (!fragment) {
    return document;
  }

  if (!isFullHtmlDocument(document)) {
    return `${fragment}${document}`;
  }

  if (/<body(?:\s[^>]*)?>/iu.test(document)) {
    return document.replace(
      /<body(?:\s[^>]*)?>/iu,
      (openingBody) => `${openingBody}${fragment}`
    );
  }

  if (/<\/head>/iu.test(document)) {
    return document.replace(/<\/head>/iu, `</head>${fragment}`);
  }

  return document.replace(
    /<html(?:\s[^>]*)?>/iu,
    (openingHtml) => `${openingHtml}${fragment}`
  );
}

function authoredTextToHtml(value) {
  return escapeHtml(value).replace(/\r\n|\r|\n/gu, '<br>');
}

function insertHtmlBeforeHeadClose(html, addition) {
  const document = String(html || '');
  const fragment = String(addition || '');
  if (!fragment || !/<\/head>/iu.test(document)) {
    return document;
  }
  return document.replace(/<\/head>/iu, `${fragment}</head>`);
}

function buildBrandHeaderCardHtml(branding) {
  const logo = branding.logoUrl
    ? `<img src="${escapeAttribute(branding.logoUrl)}" alt="" width="20" style="display: inline-block; width: 20px; max-width: 20px; height: auto; margin: 0 8px 0 0; vertical-align: middle; border: 0;">`
    : '';
  const introRow = branding.intro
    ? [
        '<tr>',
        `<td align="left" class="email-brand-cell email-brand-intro" style="padding: 14px 20px 16px; border-top: 1px solid ${EMAIL_HAIRLINE}; font-family: ${EMAIL_FONT}; font-size: 14px; line-height: 1.55; color: ${EMAIL_BODY_TEXT};">${authoredTextToHtml(branding.intro)}</td>`,
        '</tr>',
      ].join('')
    : '';

  return [
    `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" class="email-brand-card" style="width: 100%; border-collapse: separate; border: 1px solid ${EMAIL_CARD_BORDER}; border-radius: 6px; background-color: ${EMAIL_CARD_BG}; margin-bottom: 12px;">`,
    '<tr>',
    `<td align="left" class="email-brand-cell" style="padding: 14px 20px; font-family: ${EMAIL_FONT};">`,
    logo,
    `<span style="font-size: 14px; line-height: 1.4; font-weight: 600; letter-spacing: -0.01em; color: ${escapeAttribute(branding.accentColor)}; vertical-align: middle;">${escapeHtml(branding.fromName)}</span>`,
    '</td>',
    '</tr>',
    introRow,
    '</table>',
  ].join('');
}

function buildBrandFooterCardHtml(branding) {
  const hasButton = Boolean(branding.callToAction);
  const hasFooter = Boolean(branding.footer);
  if (!hasButton && !hasFooter) {
    return '';
  }

  const buttonTextColor = hasButton
    ? contrastTextColor(branding.accentColor)
    : '#ffffff';
  const buttonRow = hasButton
    ? [
        '<tr>',
        `<td align="left" class="email-brand-cell" style="padding: 14px 20px ${hasFooter ? '12px' : '14px'};">`,
        '<table role="presentation" cellspacing="0" cellpadding="0" border="0" style="border-collapse: separate; display: inline-table;"><tr>',
        `<td bgcolor="${escapeAttribute(branding.accentColor)}" style="border-radius: 5px; background-color: ${escapeAttribute(branding.accentColor)};">`,
        `<a href="${escapeAttribute(branding.callToAction.url)}" style="display: inline-block; padding: 9px 15px; color: ${buttonTextColor}; font-family: ${EMAIL_FONT}; font-size: 13px; line-height: 1.2; font-weight: 600; text-decoration: none;">${escapeHtml(branding.callToAction.label)}</a>`,
        '</td></tr></table>',
        '</td>',
        '</tr>',
      ].join('')
    : '';

  const footerRow = hasFooter
    ? [
        '<tr>',
        `<td align="left" class="email-brand-cell" style="padding: ${hasButton ? '12px' : '14px'} 20px 14px;${hasButton ? ` border-top: 1px solid ${EMAIL_UTILITY_HAIRLINE};` : ''} font-family: ${EMAIL_FONT}; font-size: 12px; line-height: 1.5; color: ${EMAIL_MUTED};">${authoredTextToHtml(branding.footer)}</td>`,
        '</tr>',
      ].join('')
    : '';

  return [
    `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" class="email-brand-footer" style="width: 100%; border-collapse: separate; border: 1px solid ${EMAIL_CARD_BORDER}; border-radius: 6px; background-color: ${EMAIL_UTILITY_BG}; margin-top: 12px;">`,
    buttonRow,
    footerRow,
    '</table>',
  ].join('');
}

function buildExternalBrandPrefixHtml(branding) {
  return [
    `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="width: 100%; border-collapse: collapse; background-color: ${EMAIL_CANVAS_BG};">`,
    '<tr>',
    '<td class="email-gutter" align="center" style="padding: 18px 14px;">',
    '<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="width: 100%; max-width: 640px; border-collapse: collapse;">',
    '<tr>',
    '<td align="left" style="padding: 0;">',
    buildBrandHeaderCardHtml(branding),
    `${EMAIL_SHELL_CARD_MARKER} style="width: 100%; border-collapse: separate; border: 1px solid ${EMAIL_CARD_BORDER}; border-radius: 6px; background-color: ${EMAIL_CARD_BG};">`,
    '<tr>',
    `<td class="email-content" align="left" style="padding: 18px 20px; font-family: ${EMAIL_FONT}; font-size: 14px; line-height: 1.55; color: ${EMAIL_BODY_TEXT};">`,
  ].join('');
}

function buildExternalBrandSuffixHtml(branding) {
  return [
    '</td>',
    '</tr>',
    '</table>',
    buildBrandFooterCardHtml(branding),
    '</td></tr></table></td></tr></table>',
  ].join('');
}

// Inbox preview line (preheader). Mail apps show the first text of the body
// as the snippet under the subject. A branded email starts with the brand
// name and intro in table cells with nothing between them, so the snippet
// read "Respark ReportsHello,". A hidden first line puts the start of the
// message there instead; the padding after it stops apps reading on into the
// body. Unbranded emails already start with the message.
const EMAIL_PREVIEW_MAX_CHARACTERS = 150;
const EMAIL_PREVIEW_PADDING = '&#847;&zwnj;&nbsp;'.repeat(60);

function buildEmailPreviewHtml(text) {
  const collapsed = String(text || '').replace(/\s+/gu, ' ').trim();
  if (!collapsed) {
    return '';
  }
  const preview =
    collapsed.length > EMAIL_PREVIEW_MAX_CHARACTERS
      ? `${collapsed.slice(0, EMAIL_PREVIEW_MAX_CHARACTERS - 3).trimEnd()}...`
      : collapsed;
  return `<div style="display: none; max-height: 0; max-width: 0; overflow: hidden; opacity: 0; mso-hide: all; font-size: 1px; line-height: 1px; color: ${EMAIL_CANVAS_BG};">${escapeHtml(preview)}${EMAIL_PREVIEW_PADDING}</div>`;
}

function renderBrandedEmail({
  branding,
  baseTextBody,
  baseHtmlBody,
  // The message alone, without download links; defaults to the text body.
  previewText = baseTextBody,
}) {
  const textSegments = [
    branding.fromName,
    branding.intro,
    baseTextBody,
    branding.callToAction
      ? `${branding.callToAction.label}: ${branding.callToAction.url}`
      : '',
    branding.footer,
  ].filter((segment) => typeof segment === 'string' && segment.length > 0);

  const document = String(baseHtmlBody || '');
  const cardIndex = document.indexOf(EMAIL_SHELL_CARD_MARKER);
  const closeIndex = document.lastIndexOf(EMAIL_SHELL_CLOSE_MARKER);

  let htmlBody;
  if (cardIndex !== -1 && closeIndex !== -1 && closeIndex > cardIndex) {
    // Base document already uses wrapEmailHtml's centered 640px shell: insert
    // the brand header and footer cards directly beside the content card so
    // there is never nested double-gutter padding.
    const headerCard = buildBrandHeaderCardHtml(branding);
    const footerCard = buildBrandFooterCardHtml(branding);
    htmlBody =
      document.slice(0, cardIndex) +
      headerCard +
      document.slice(cardIndex, closeIndex) +
      footerCard +
      document.slice(closeIndex);
  } else {
    const withStyle = insertHtmlBeforeHeadClose(document, EMAIL_RESPONSIVE_STYLE);
    const withHeader = insertHtmlAfterBodyOpen(
      withStyle,
      buildExternalBrandPrefixHtml(branding)
    );
    htmlBody = appendHtmlBeforeBodyClose(
      withHeader,
      buildExternalBrandSuffixHtml(branding)
    );
  }

  return {
    textBody: textSegments.join('\n\n'),
    htmlBody: insertHtmlAfterBodyOpen(
      htmlBody,
      buildEmailPreviewHtml(previewText)
    ),
  };
}

function buildEmailBodies(input) {
  const { branding = null, ...baseInput } = input || {};
  const baseBodies = buildBaseEmailBodies(baseInput);
  if (!branding) {
    return baseBodies;
  }

  return renderBrandedEmail({
    branding,
    baseTextBody: baseBodies.textBody,
    baseHtmlBody: baseBodies.htmlBody,
    emailLayout: baseInput.emailLayout,
    previewText: baseInput.emailTextMessage || baseInput.emailMessage || '',
  });
}

function encodeMimeBodyPart(value, { splitAsciiLines = false } = {}) {
  const content = String(value ?? '');
  if (/^[\x00-\x7f]*$/u.test(content)) {
    return {
      transferEncoding: '7bit',
      bodyParts: splitAsciiLines ? content.split('\n') : [content],
    };
  }

  return {
    transferEncoding: 'base64',
    bodyParts:
      Buffer.from(content, 'utf8').toString('base64').match(/.{1,76}/g) || [],
  };
}

function estimateMimeBodyPartSizeBytes(
  value,
  { splitAsciiLines = false } = {}
) {
  const part = encodeMimeBodyPart(value, { splitAsciiLines });
  return Buffer.byteLength(part.bodyParts.join('\r\n'), 'ascii');
}

function createRawEmail({
  from,
  to,
  subject,
  textBody,
  htmlBody,
  replyTo = null,
  attachments = [],
}) {
  const normalizedAttachments = Array.isArray(attachments) ? attachments : [];

  const mixedBoundary =
    'MixedBoundary_' + Math.random().toString(36).substring(2);
  const altBoundary = 'AltBoundary_' + Math.random().toString(36).substring(2);

  const safeFrom = stripHeaderLineBreaks(from);
  const toHeader = (Array.isArray(to) ? to : [to])
    .map((value) => stripHeaderLineBreaks(value))
    .join(', ');
  const safeSubject = encodeRfc2047Header(subject);
  const safeReplyTo = replyTo ? stripHeaderLineBreaks(replyTo) : null;
  const textPart = encodeMimeBodyPart(textBody, { splitAsciiLines: true });
  const htmlPart = encodeMimeBodyPart(wrapEmailHtml(htmlBody));

  const rawParts = [
    `From: ${safeFrom}`,
    `To: ${toHeader}`,
    `Subject: ${safeSubject}`,
    ...(safeReplyTo ? [`Reply-To: ${safeReplyTo}`] : []),
    'MIME-Version: 1.0',
    `Content-Type: multipart/mixed; boundary="${mixedBoundary}"`,
    '',
    `--${mixedBoundary}`,
    `Content-Type: multipart/alternative; boundary="${altBoundary}"`,
    '',
    `--${altBoundary}`,
    'Content-Type: text/plain; charset=UTF-8',
    `Content-Transfer-Encoding: ${textPart.transferEncoding}`,
    '',
    ...textPart.bodyParts,
    '',
    `--${altBoundary}`,
    'Content-Type: text/html; charset=UTF-8',
    `Content-Transfer-Encoding: ${htmlPart.transferEncoding}`,
    '',
    ...htmlPart.bodyParts,
    '',
    `--${altBoundary}--`,
    '',
  ];

  for (const attachment of normalizedAttachments) {
    if (!attachment?.fileBuffer) {
      continue;
    }
    const base64File = Buffer.from(attachment.fileBuffer)
      .toString('base64')
      .match(/.{1,76}/g) || [];
    const base64Lines = Array.isArray(base64File)
      ? base64File.join('\r\n')
      : '';
    rawParts.push(
      `--${mixedBoundary}`,
      `Content-Type: ${attachment.contentType}; name="${attachment.name}"`,
      `Content-Disposition: attachment; filename="${attachment.name}"`,
      'Content-Transfer-Encoding: base64',
      '',
      base64Lines,
      ''
    );
  }

  rawParts.push(`--${mixedBoundary}--`);

  const rawEmail = rawParts.join('\r\n');

  return Buffer.from(rawEmail);
}

module.exports = {
  getAttachmentContentType,
  getAttachmentFilename,
  buildBaseEmailBodies,
  buildEmailBodies,
  createRawEmail,
  estimateMimeBodyPartSizeBytes,
  wrapEmailHtml,
  appendHtmlBeforeBodyClose,
  insertHtmlAfterBodyOpen,
  renderBrandedEmail,
};
