const { z } = require('zod');
const { AppError } = require('../utils/errors.cjs');

const LABEL_PRESETS = {
  '50x25': { id: '50x25', label: '50 mm × 25 mm (Standard Hang Tag)', widthMm: 50, heightMm: 25 },
  '50x30': { id: '50x30', label: '50 mm × 30 mm (Detailed Suit Label)', widthMm: 50, heightMm: 30 },
  '40x30': { id: '40x30', label: '40 mm × 30 mm (Compact Label)', widthMm: 40, heightMm: 30 },
};

const MAX_SVG_LENGTH = 65536;
const MAX_PRINT_COPIES = 200;

let activePrintInProgress = false;

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Strictly validates renderer-generated JsBarcode SVG markup before embedding in print HTML.
 * Rejects scripts, foreignObject, external references, event handlers, and entity declarations.
 *
 * @param {string} svgMarkup
 * @returns {string}
 */
function validateSvgMarkup(svgMarkup) {
  const trimmed = String(svgMarkup ?? '').trim();
  if (!trimmed || trimmed.length > MAX_SVG_LENGTH) {
    throw new AppError('INVALID_LABEL_SVG', 'Barcode SVG payload is missing or exceeds size limit.');
  }

  if (!/^<svg[\s>]/i.test(trimmed) || !/<\/svg>$/i.test(trimmed)) {
    throw new AppError('INVALID_LABEL_SVG', 'Barcode SVG payload must be a valid <svg> element.');
  }

  const forbiddenPatterns = [
    /<script\b/i,
    /<foreignObject\b/i,
    /<iframe\b/i,
    /<object\b/i,
    /<embed\b/i,
    /<image\b/i,
    /<use\b/i,
    /<!ENTITY\b/i,
    /<!DOCTYPE\b/i,
    /\bon[a-z]+\s*=/i,
    /javascript:/i,
    /data:/i,
  ];

  for (const pattern of forbiddenPatterns) {
    if (pattern.test(trimmed)) {
      throw new AppError('INVALID_LABEL_SVG', 'Barcode SVG payload contains disallowed markup.');
    }
  }

  return trimmed;
}

const labelItemSchema = z.object({
  code: z.string().trim().min(1).max(64),
  symbology: z.enum(['CODE128', 'EAN13', 'UPCA', 'EAN8', 'CODE39']),
  productName: z.string().trim().min(1).max(120),
  designCode: z.string().trim().min(1).max(40),
  sizeName: z.string().trim().min(1).max(40),
  colorName: z.string().trim().min(1).max(40),
  sku: z.string().trim().min(1).max(48),
  priceDisplay: z.string().trim().max(40).optional(),
  copies: z.number().int().min(1).max(MAX_PRINT_COPIES).default(1),
  svgMarkup: z.string().min(1).max(MAX_SVG_LENGTH),
});

const printLabelsSchema = z.object({
  widthMm: z.number().int().min(20).max(120),
  heightMm: z.number().int().min(15).max(120),
  showPrice: z.boolean().default(true),
  printerName: z.string().trim().max(150).optional(),
  items: z.array(labelItemSchema).min(1, 'Select at least one label to print').max(50),
});

/**
 * Generates self-contained print HTML with exact @page and .label millimeter dimensions.
 *
 * @param {z.infer<typeof printLabelsSchema>} payload
 * @returns {{ html: string, totalCopies: number }}
 */
function buildLabelPrintHtml(payload) {
  const { widthMm, heightMm, showPrice, items } = payload;
  let totalCopies = 0;
  const labelBlocks = [];

  for (const item of items) {
    const safeSvg = validateSvgMarkup(item.svgMarkup);
    totalCopies += item.copies;
    if (totalCopies > MAX_PRINT_COPIES) {
      throw new AppError('VALIDATION_ERROR', `Cannot print more than ${MAX_PRINT_COPIES} labels in one job.`);
    }

    const priceHtml =
      showPrice && item.priceDisplay
        ? `<div class="price">${escapeHtml(item.priceDisplay)}</div>`
        : '';

    const block = `
      <section class="label">
        <div class="header">
          <div class="product-name">${escapeHtml(item.productName)}</div>
          ${priceHtml}
        </div>
        <div class="meta">${escapeHtml(item.designCode)} · ${escapeHtml(item.sizeName)} / ${escapeHtml(item.colorName)}</div>
        <div class="barcode-wrap">${safeSvg}</div>
        <div class="footer">
          <span class="sku">${escapeHtml(item.sku)}</span>
          <span class="symbology">${escapeHtml(item.symbology)}</span>
        </div>
      </section>
    `;

    for (let i = 0; i < item.copies; i += 1) {
      labelBlocks.push(block);
    }
  }

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>POSHAK Labels (${widthMm}mm x ${heightMm}mm)</title>
  <style>
    @page {
      size: ${widthMm}mm ${heightMm}mm;
      margin: 0;
    }
    * {
      box-sizing: border-box;
      margin: 0;
      padding: 0;
    }
    html, body {
      width: ${widthMm}mm;
      font-family: Arial, Helvetica, sans-serif;
      color: #000;
      background: #fff;
      -webkit-print-color-adjust: exact;
      print-color-adjust: exact;
    }
    .label {
      width: ${widthMm}mm;
      height: ${heightMm}mm;
      padding: 1.5mm 2mm;
      display: flex;
      flex-direction: column;
      justify-content: space-between;
      overflow: hidden;
      page-break-after: always;
      break-after: page;
    }
    .label:last-child {
      page-break-after: auto;
      break-after: auto;
    }
    .header {
      display: flex;
      justify-content: space-between;
      align-items: baseline;
      gap: 1.5mm;
    }
    .product-name {
      font-size: 7.5pt;
      font-weight: 700;
      line-height: 1.1;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      flex: 1;
    }
    .price {
      font-size: 7.5pt;
      font-weight: 700;
      white-space: nowrap;
    }
    .meta {
      font-size: 6.5pt;
      line-height: 1.1;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .barcode-wrap {
      flex: 1;
      display: flex;
      align-items: center;
      justify-content: center;
      min-height: 0;
      padding: 0.5mm 0;
    }
    .barcode-wrap svg {
      max-width: 100%;
      max-height: 100%;
      width: auto;
      height: auto;
      display: block;
    }
    .footer {
      display: flex;
      justify-content: space-between;
      align-items: center;
      font-size: 5.5pt;
      line-height: 1;
      color: #222;
    }
    .sku {
      font-family: monospace;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .symbology {
      text-transform: uppercase;
      margin-left: 1mm;
    }
  </style>
</head>
<body>
${labelBlocks.join('\n')}
</body>
</html>`;

  return { html, totalCopies };
}

/**
 * Lists available OS printers via Electron webContents.getPrintersAsync().
 *
 * @param {import('electron').WebContents} webContents
 */
async function listAvailablePrinters(webContents) {
  if (!webContents || typeof webContents.getPrintersAsync !== 'function') {
    return [];
  }
  const printers = await webContents.getPrintersAsync();
  return printers.map((p) => ({
    name: p.name,
    displayName: p.displayName || p.name,
    isDefault: Boolean(p.isDefault),
    status: p.status,
  }));
}

/**
 * Prints labels in an isolated, sandboxed hidden BrowserWindow with a single-flight lock.
 * Distinguishes Electron's documented "Print job canceled" failureReason from actual failures.
 *
 * @param {unknown} input
 * @param {{
 *   createWindow: () => import('electron').BrowserWindow,
 *   getPrintersAsync: () => Promise<Array<{ name: string, displayName?: string, isDefault?: boolean }>>,
 * }} deps
 */
async function printLabels(input, deps) {
  const parsed = printLabelsSchema.parse(input);

  if (activePrintInProgress) {
    throw new AppError(
      'PRINT_IN_PROGRESS',
      'Another label print job is already in progress. Please wait for it to finish.',
    );
  }

  const { html, totalCopies } = buildLabelPrintHtml(parsed);

  activePrintInProgress = true;
  let win = null;

  try {
    const printers = await deps.getPrintersAsync();
    if (!Array.isArray(printers) || printers.length === 0) {
      throw new AppError(
        'PRINTER_UNAVAILABLE',
        'No printers were detected on this system. Connect or install a printer driver first.',
      );
    }

    const requestedPrinter = parsed.printerName?.trim();
    if (requestedPrinter) {
      const found = printers.some((p) => p.name === requestedPrinter);
      if (!found) {
        throw new AppError(
          'PRINTER_UNAVAILABLE',
          `Configured printer "${requestedPrinter}" is not available.`,
        );
      }
    }

    win = deps.createWindow();

    await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);

    const printOptions = {
      silent: false,
      printBackground: true,
      margins: { marginType: 'none' },
      ...(requestedPrinter ? { deviceName: requestedPrinter } : {}),
    };

    const result = await new Promise((resolve, reject) => {
      win.webContents.print(printOptions, (success, failureReason) => {
        if (success) {
          resolve({
            status: 'PRINTED',
            printedCount: totalCopies,
            widthMm: parsed.widthMm,
            heightMm: parsed.heightMm,
          });
          return;
        }

        if (failureReason === 'Print job canceled') {
          resolve({
            status: 'CANCELLED',
            printedCount: 0,
            widthMm: parsed.widthMm,
            heightMm: parsed.heightMm,
            reason: 'Print job canceled',
          });
          return;
        }

        reject(
          new AppError(
            'PRINT_FAILED',
            failureReason ? `Printing failed: ${failureReason}` : 'Printing failed.',
          ),
        );
      });
    });

    return result;
  } finally {
    if (win && typeof win.isDestroyed === 'function' && !win.isDestroyed()) {
      win.close();
    }
    activePrintInProgress = false;
  }
}

module.exports = {
  LABEL_PRESETS,
  MAX_PRINT_COPIES,
  validateSvgMarkup,
  buildLabelPrintHtml,
  listAvailablePrinters,
  printLabels,
};
