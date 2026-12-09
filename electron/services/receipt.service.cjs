const { z } = require('zod');
const { AppError } = require('../utils/errors.cjs');
const { listSettings } = require('./settings.service.cjs');
const { getSale } = require('./sales.service.cjs');
const { getSalesReturn } = require('./returns.service.cjs');

let activeReceiptPrintInProgress = false;

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Builds 58mm or 80mm thermal customer receipt HTML from a persisted Sale and AppSetting values.
 *
 * @param {{
 *   sale: ReturnType<typeof import('./sales.service.cjs').getSale> extends Promise<infer T> ? T : never,
 *   settings: Record<string, string>,
 *   paperWidthMm: 58 | 80,
 *   isReprint: boolean,
 * }} params
 */
function buildReceiptHtml({ sale, settings, paperWidthMm, isReprint }) {
  const shopName = settings['shop.name'] || 'POSHAK';
  const shopPhone = settings['shop.phone'] || '';
  const shopAddress = settings['shop.address'] || '';
  const shopCity = settings['shop.city'] || '';
  const footer = settings['receipt.footer'] || 'Thank you for shopping at POSHAK!';
  const payment = sale.payments[0];

  const itemsHtml = sale.items
    .map((item) => {
      const discountLine =
        BigInt(item.discountPaisa) > 0n
          ? `<div class="subline">Item Discount: -${escapeHtml(item.discountDisplay)}</div>`
          : '';
      return `
        <div class="item">
          <div class="item-title">${escapeHtml(item.productNameSnapshot)}</div>
          <div class="subline">${escapeHtml(item.sizeSnapshot)} / ${escapeHtml(item.colorSnapshot)} · ${escapeHtml(item.skuSnapshot)}</div>
          <div class="row">
            <span>${item.quantity} × ${escapeHtml(item.unitPriceDisplay)}</span>
            <strong>${escapeHtml(item.lineTotalDisplay)}</strong>
          </div>
          ${discountLine}
        </div>
      `;
    })
    .join('\n');

  const itemDiscRow =
    BigInt(sale.itemDiscountTotalPaisa) > 0n
      ? `<div class="row"><span>Item Discounts</span><span>-${escapeHtml(sale.itemDiscountTotalDisplay)}</span></div>`
      : '';
  const invDiscRow =
    BigInt(sale.invoiceDiscountPaisa) > 0n
      ? `<div class="row"><span>Invoice Discount</span><span>-${escapeHtml(sale.invoiceDiscountDisplay)}</span></div>`
      : '';

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Receipt ${escapeHtml(sale.invoiceNo)}</title>
  <style>
    @page {
      size: ${paperWidthMm}mm auto;
      margin: 0;
    }
    * { box-sizing: border-box; margin: 0; padding: 0; }
    html, body {
      width: ${paperWidthMm}mm;
      font-family: Arial, Helvetica, sans-serif;
      font-size: ${paperWidthMm === 58 ? '8pt' : '9pt'};
      color: #000;
      background: #fff;
      padding: 2.5mm;
    }
    .center { text-align: center; }
    .reprint {
      border: 1px dashed #000;
      padding: 1mm;
      margin-bottom: 1.5mm;
      font-weight: 700;
      text-align: center;
    }
    .shop-name { font-size: ${paperWidthMm === 58 ? '11pt' : '13pt'}; font-weight: 700; }
    .muted { font-size: 7.5pt; color: #222; }
    .divider { border-top: 1px dashed #000; margin: 2mm 0; }
    .row { display: flex; justify-content: space-between; gap: 2mm; }
    .item { margin-bottom: 1.5mm; }
    .item-title { font-weight: 600; }
    .subline { font-size: 7.5pt; color: #333; }
    .total { font-size: ${paperWidthMm === 58 ? '10pt' : '11pt'}; font-weight: 700; }
  </style>
</head>
<body>
  ${isReprint ? '<div class="reprint">*** REPRINT ***</div>' : ''}
  <div class="center">
    <div class="shop-name">${escapeHtml(shopName)}</div>
    ${shopAddress ? `<div class="muted">${escapeHtml(shopAddress)}${shopCity ? `, ${escapeHtml(shopCity)}` : ''}</div>` : ''}
    ${shopPhone ? `<div class="muted">Tel: ${escapeHtml(shopPhone)}</div>` : ''}
  </div>
  <div class="divider"></div>
  <div class="row"><span>Invoice:</span><strong>${escapeHtml(sale.invoiceNo)}</strong></div>
  <div class="row"><span>Date:</span><span>${escapeHtml(new Date(sale.soldAt).toLocaleString())}</span></div>
  <div class="row"><span>Cashier:</span><span>${escapeHtml(sale.actorName)}</span></div>
  <div class="divider"></div>
  ${itemsHtml}
  <div class="divider"></div>
  <div class="row"><span>Subtotal</span><span>${escapeHtml(sale.subtotalDisplay)}</span></div>
  ${itemDiscRow}
  ${invDiscRow}
  <div class="row total" style="margin-top: 1mm;">
    <span>TOTAL</span>
    <span>${escapeHtml(sale.grandTotalDisplay)}</span>
  </div>
  ${
    payment
      ? `
  <div class="divider"></div>
  <div class="row"><span>Cash Received</span><span>${escapeHtml(payment.amountReceivedDisplay)}</span></div>
  <div class="row"><span>Change Returned</span><span>${escapeHtml(payment.changeReturnedDisplay)}</span></div>
  `
      : ''
  }
  <div class="divider"></div>
  <div class="center muted">${escapeHtml(footer)}</div>
</body>
</html>`;
}

const printReceiptSchema = z.object({
  saleId: z.string().trim().min(1),
  isReprint: z.boolean().optional().default(false),
  paperWidthMm: z.union([z.literal(58), z.literal(80)]).optional(),
  printerName: z.string().trim().max(150).optional(),
});

/**
 * Read-only receipt printing / reprinting via an isolated sandboxed hidden BrowserWindow.
 * Never creates a Sale, SalePayment, or StockMovement.
 */
async function printSaleReceipt(prisma, input, deps) {
  const parsed = printReceiptSchema.parse(input);
  const sale = await getSale(prisma, { id: parsed.saleId });

  const settingsList = await listSettings(prisma);
  const settings = Object.fromEntries(settingsList.map((s) => [s.key, s.value]));
  const paperWidthMm =
    parsed.paperWidthMm ?? (settings['receipt.paperWidthMm'] === '58' ? 58 : 80);
  const requestedPrinter = (parsed.printerName ?? settings['receipt.printerName'] ?? '').trim();

  return runReceiptPrintJob(
    {
      html: buildReceiptHtml({
        sale,
        settings,
        paperWidthMm,
        isReprint: parsed.isReprint,
      }),
      docNo: sale.invoiceNo,
      paperWidthMm,
      isReprint: parsed.isReprint,
      requestedPrinter,
    },
    deps,
  );
}

/**
 * Builds 58mm or 80mm thermal receipt HTML for a SalesReturn or Exchange.
 */
function buildReturnReceiptHtml({ salesReturn, settings, paperWidthMm, isReprint }) {
  const shopName = settings['shop.name'] || 'POSHAK';
  const shopPhone = settings['shop.phone'] || '';
  const shopAddress = settings['shop.address'] || '';
  const shopCity = settings['shop.city'] || '';
  const footer = settings['receipt.footer'] || 'Thank you for shopping at POSHAK!';

  const returnedItemsHtml = salesReturn.items
    .map(
      (item) => `
      <div class="item">
        <div class="item-title">${escapeHtml(item.productNameSnapshot)}</div>
        <div class="subline">${escapeHtml(item.sizeSnapshot)} / ${escapeHtml(item.colorSnapshot)} · ${escapeHtml(item.skuSnapshot)} (${escapeHtml(item.condition)})</div>
        <div class="row">
          <span>Return Qty: ${item.quantity}</span>
          <strong>-${escapeHtml(item.refundAmountDisplay)}</strong>
        </div>
      </div>
    `,
    )
    .join('\n');

  const exchangeItemsHtml =
    salesReturn.exchangeItems.length > 0
      ? `
    <div class="divider"></div>
    <div class="section-label">EXCHANGE ITEMS</div>
    ${salesReturn.exchangeItems
      .map((ex) => {
        const discLine =
          BigInt(ex.discountPaisa) > 0n
            ? `<div class="subline">Item Discount: -${escapeHtml(ex.discountDisplay)}</div>`
            : '';
        return `
          <div class="item">
            <div class="item-title">${escapeHtml(ex.productNameSnapshot)}</div>
            <div class="subline">${escapeHtml(ex.sizeSnapshot)} / ${escapeHtml(ex.colorSnapshot)} · ${escapeHtml(ex.skuSnapshot)}</div>
            <div class="row">
              <span>${ex.quantity} × ${escapeHtml(ex.unitPriceDisplay)}</span>
              <strong>${escapeHtml(ex.lineTotalDisplay)}</strong>
            </div>
            ${discLine}
          </div>
        `;
      })
      .join('\n')}
    `
      : '';

  let settlementHtml = '';
  if (salesReturn.settlementType === 'CASH_REFUND') {
    settlementHtml = `<div class="row total"><span>CASH REFUND</span><span>${escapeHtml(salesReturn.cashRefundDisplay)}</span></div>`;
  } else if (salesReturn.settlementType === 'CASH_ADDITIONAL_PAYMENT') {
    settlementHtml = `
      <div class="row total"><span>ADDITIONAL DUE</span><span>${escapeHtml(salesReturn.netDifferenceDisplay)}</span></div>
      <div class="row"><span>Cash Received</span><span>${escapeHtml(salesReturn.cashReceivedDisplay)}</span></div>
      <div class="row"><span>Change Returned</span><span>${escapeHtml(salesReturn.changeReturnedDisplay)}</span></div>
    `;
  } else if (salesReturn.settlementType === 'EVEN_EXCHANGE') {
    settlementHtml = `<div class="row total"><span>SETTLEMENT</span><span>EVEN EXCHANGE (Rs 0)</span></div>`;
  } else {
    settlementHtml = `<div class="row total"><span>SETTLEMENT</span><span>NO CASH MOVEMENT</span></div>`;
  }

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>${escapeHtml(salesReturn.type)} Receipt ${escapeHtml(salesReturn.returnNo)}</title>
  <style>
    @page {
      size: ${paperWidthMm}mm auto;
      margin: 0;
    }
    * { box-sizing: border-box; margin: 0; padding: 0; }
    html, body {
      width: ${paperWidthMm}mm;
      font-family: Arial, Helvetica, sans-serif;
      font-size: ${paperWidthMm === 58 ? '8pt' : '9pt'};
      color: #000;
      background: #fff;
      padding: 2.5mm;
    }
    .center { text-align: center; }
    .reprint {
      border: 1px dashed #000;
      padding: 1mm;
      margin-bottom: 1.5mm;
      font-weight: 700;
      text-align: center;
    }
    .shop-name { font-size: ${paperWidthMm === 58 ? '11pt' : '13pt'}; font-weight: 700; }
    .section-label { font-weight: 700; font-size: 7.5pt; margin-bottom: 1mm; }
    .muted { font-size: 7.5pt; color: #222; }
    .divider { border-top: 1px dashed #000; margin: 2mm 0; }
    .row { display: flex; justify-content: space-between; gap: 2mm; }
    .item { margin-bottom: 1.5mm; }
    .item-title { font-weight: 600; }
    .subline { font-size: 7.5pt; color: #333; }
    .total { font-size: ${paperWidthMm === 58 ? '10pt' : '11pt'}; font-weight: 700; }
  </style>
</head>
<body>
  ${isReprint ? '<div class="reprint">*** REPRINT ***</div>' : ''}
  <div class="center">
    <div class="shop-name">${escapeHtml(shopName)}</div>
    ${shopAddress ? `<div class="muted">${escapeHtml(shopAddress)}${shopCity ? `, ${escapeHtml(shopCity)}` : ''}</div>` : ''}
    ${shopPhone ? `<div class="muted">Tel: ${escapeHtml(shopPhone)}</div>` : ''}
    <div class="muted" style="font-weight: 700; margin-top: 1mm;">${escapeHtml(salesReturn.type === 'EXCHANGE' ? 'SALES EXCHANGE RECEIPT' : 'SALES RETURN RECEIPT')}</div>
  </div>
  <div class="divider"></div>
  <div class="row"><span>Return No:</span><strong>${escapeHtml(salesReturn.returnNo)}</strong></div>
  <div class="row"><span>Orig. Invoice:</span><span>${escapeHtml(salesReturn.originalInvoiceNo)}</span></div>
  <div class="row"><span>Date:</span><span>${escapeHtml(new Date(salesReturn.processedAt).toLocaleString())}</span></div>
  <div class="row"><span>Processed By:</span><span>${escapeHtml(salesReturn.actorName)}</span></div>
  <div class="subline">Reason: ${escapeHtml(salesReturn.reason)}</div>
  <div class="divider"></div>
  <div class="section-label">RETURNED ITEMS</div>
  ${returnedItemsHtml}
  ${exchangeItemsHtml}
  <div class="divider"></div>
  <div class="row"><span>Return Value</span><span>${escapeHtml(salesReturn.totalReturnValueDisplay)}</span></div>
  ${
    salesReturn.type === 'EXCHANGE'
      ? `<div class="row"><span>Replacement Value</span><span>${escapeHtml(salesReturn.totalReplacementValueDisplay)}</span></div>`
      : ''
  }
  ${settlementHtml}
  <div class="divider"></div>
  <div class="center muted">${escapeHtml(footer)}</div>
</body>
</html>`;
}

const printReturnReceiptSchema = z.object({
  salesReturnId: z.string().trim().min(1),
  isReprint: z.boolean().optional().default(false),
  paperWidthMm: z.union([z.literal(58), z.literal(80)]).optional(),
  printerName: z.string().trim().max(150).optional(),
});

async function printReturnReceipt(prisma, input, deps) {
  const parsed = printReturnReceiptSchema.parse(input);
  const salesReturn = await getSalesReturn(prisma, { id: parsed.salesReturnId });

  const settingsList = await listSettings(prisma);
  const settings = Object.fromEntries(settingsList.map((s) => [s.key, s.value]));
  const paperWidthMm =
    parsed.paperWidthMm ?? (settings['receipt.paperWidthMm'] === '58' ? 58 : 80);
  const requestedPrinter = (parsed.printerName ?? settings['receipt.printerName'] ?? '').trim();

  return runReceiptPrintJob(
    {
      html: buildReturnReceiptHtml({
        salesReturn,
        settings,
        paperWidthMm,
        isReprint: parsed.isReprint,
      }),
      docNo: salesReturn.returnNo,
      paperWidthMm,
      isReprint: parsed.isReprint,
      requestedPrinter,
    },
    deps,
  );
}

async function runReceiptPrintJob({ html, docNo, paperWidthMm, isReprint, requestedPrinter }, deps) {

  if (activeReceiptPrintInProgress) {
    throw new AppError(
      'PRINT_IN_PROGRESS',
      'Another receipt print job is already in progress.',
    );
  }

  activeReceiptPrintInProgress = true;
  let win = null;

  try {
    const printers = await deps.getPrintersAsync();
    if (!Array.isArray(printers) || printers.length === 0) {
      throw new AppError(
        'PRINTER_UNAVAILABLE',
        'No printers were detected on this system.',
      );
    }

    if (requestedPrinter && !printers.some((p) => p.name === requestedPrinter)) {
      throw new AppError(
        'PRINTER_UNAVAILABLE',
        `Configured receipt printer "${requestedPrinter}" is not available.`,
      );
    }

    win = deps.createWindow();
    await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);

    const printOptions = {
      silent: false,
      printBackground: true,
      margins: { marginType: 'none' },
      ...(requestedPrinter ? { deviceName: requestedPrinter } : {}),
    };

    return await new Promise((resolve, reject) => {
      win.webContents.print(printOptions, (success, failureReason) => {
        if (success) {
          resolve({
            status: 'PRINTED',
            invoiceNo: docNo,
            paperWidthMm,
            isReprint,
          });
          return;
        }
        if (failureReason === 'Print job canceled') {
          resolve({
            status: 'CANCELLED',
            invoiceNo: docNo,
            paperWidthMm,
            isReprint,
            reason: 'Print job canceled',
          });
          return;
        }
        reject(
          new AppError(
            'PRINT_FAILED',
            failureReason ? `Receipt printing failed: ${failureReason}` : 'Receipt printing failed.',
          ),
        );
      });
    });
  } finally {
    if (win && typeof win.isDestroyed === 'function' && !win.isDestroyed()) {
      win.close();
    }
    activeReceiptPrintInProgress = false;
  }
}

module.exports = {
  buildReceiptHtml,
  buildReturnReceiptHtml,
  printSaleReceipt,
  printReturnReceipt,
};
