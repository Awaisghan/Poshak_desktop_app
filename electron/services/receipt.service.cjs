const { z } = require('zod');
const { AppError } = require('../utils/errors.cjs');
const { listSettings } = require('./settings.service.cjs');
const { getSale } = require('./sales.service.cjs');
const { getSalesReturn } = require('./returns.service.cjs');
const { getCustomerPayment, listCustomerLedger } = require('./customers.service.cjs');
const { getSupplierPayment, listSupplierLedger } = require('./supplier-payables.service.cjs');
const { getProfitAndLossReport } = require('./reports.service.cjs');
const { getStockReport } = require('./stock-reports.service.cjs');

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
const WHATSAPP_ICON_SVG = `<svg class="inline-icon" width="11" height="11" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg"><path d="M20.52 3.48A11.82 11.82 0 0 0 12.06 0C5.49 0 .14 5.35.14 11.92c0 2.1.55 4.15 1.59 5.96L0 24l6.3-1.65a11.88 11.88 0 0 0 5.75 1.47h.01c6.57 0 11.92-5.35 11.92-11.92 0-3.18-1.24-6.17-3.46-8.42ZM12.06 21.8h-.01a9.87 9.87 0 0 1-5.04-1.38l-.36-.21-3.74.98 1-3.65-.24-.37a9.87 9.87 0 0 1-1.52-5.25c0-5.45 4.44-9.89 9.91-9.89 2.64 0 5.13 1.03 7 2.9a9.83 9.83 0 0 1 2.9 7c0 5.45-4.44 9.87-9.9 9.87Zm5.43-7.41c-.3-.15-1.76-.87-2.03-.97-.27-.1-.47-.15-.67.15-.2.3-.77.97-.94 1.17-.17.2-.35.22-.65.07-.3-.15-1.26-.46-2.4-1.48-.89-.79-1.49-1.77-1.66-2.07-.17-.3-.02-.46.13-.61.13-.13.3-.35.45-.52.15-.17.2-.3.3-.5.1-.2.05-.37-.02-.52-.08-.15-.67-1.61-.92-2.2-.24-.58-.49-.5-.67-.51h-.57c-.2 0-.52.07-.79.37-.27.3-1.04 1.02-1.04 2.48s1.07 2.88 1.22 3.08c.15.2 2.1 3.2 5.08 4.49.71.31 1.26.49 1.69.63.71.23 1.36.2 1.87.12.57-.09 1.76-.72 2.01-1.41.25-.7.25-1.29.17-1.41-.07-.12-.27-.2-.57-.35Z" fill="#000"/></svg>`;

const TIKTOK_ICON_SVG = `<svg class="inline-icon" width="10" height="10" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg"><path d="M19.59 6.69a4.83 4.83 0 0 1-3.77-4.25V2h-3.45v13.67a2.89 2.89 0 0 1-5.2 1.74 2.89 2.89 0 0 1 2.31-4.64c.29 0 .58.04.86.12V9.4a6.33 6.33 0 0 0-.86-.06A6.34 6.34 0 0 0 3.14 15.7a6.34 6.34 0 0 0 10.86 4.43A6.3 6.3 0 0 0 15.82 15.7V8.77a8.18 8.18 0 0 0 4.77 1.52V6.84c-.34 0-.68-.05-1-.15Z" fill="#000"/></svg>`;

function buildReceiptHtml({ sale, settings, paperWidthMm, isReprint }) {
  const rawShopName = (settings['shop.name'] || '').trim();
  const shopName = !rawShopName || rawShopName === 'POSHAK' ? 'PoShak Palace' : rawShopName;
  const shopTagline =
    (settings['shop.tagline'] || '').trim() || 'Cloth & Ready-Made Garments';
  const shopPhone1 = (settings['shop.phone'] || '').trim() || '0313-9888606';
  const shopPhone2 = (settings['shop.whatsapp'] || '').trim() || '0335-9519574';
  const shopAddress =
    (settings['shop.address'] || '').trim() ||
    'Ittefaq Market, Near Sheikh Baba Mazar, Zyarat Road, Pabbi';
  const shopCity = (settings['shop.city'] || '').trim();
  const fullAddress =
    shopCity && !shopAddress.toLowerCase().includes(shopCity.toLowerCase())
      ? `${shopAddress}, ${shopCity}`
      : shopAddress;
  const policyText =
    settings['receipt.policy'] !== undefined
      ? settings['receipt.policy']
      : 'خریدا ہوا مال واپس نہیں ہو سکتا';
  const rawFooter = (settings['receipt.footer'] || '').trim();
  const footer =
    !rawFooter || rawFooter === 'Thank you for shopping at POSHAK!'
      ? 'Thank you for shopping at PoShak Palace!'
      : rawFooter;
  const rawSocialIds =
    (settings['receipt.socialIds'] || '').trim() ||
    'tiktok.com/@poshak.palace | tiktok.com/@bilalposhak1';
  const socialLines = rawSocialIds
    .split('|')
    .map((s) => s.trim())
    .filter(Boolean);
  const payment = sale.payments[0];

  const soldDateObj = new Date(sale.soldAt);
  const dateStr = soldDateObj.toLocaleDateString('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
  const timeStr = soldDateObj.toLocaleTimeString('en-US', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  });

  const phoneItems = [shopPhone1, shopPhone2].filter(Boolean);
  const phonesHtml = phoneItems
    .map((num) => `<span class="wa-item">${WHATSAPP_ICON_SVG}<span>${escapeHtml(num)}</span></span>`)
    .join('<span class="wa-sep">|</span>');

  const socialHtml = socialLines
    .map(
      (link) =>
        `<div class="social-line">${TIKTOK_ICON_SVG}<span>${escapeHtml(link)}</span></div>`,
    )
    .join('\n');

  const itemsHtml = sale.items
    .map((item) => {
      const discountLine =
        BigInt(item.discountPaisa) > 0n
          ? `<tr><td colspan="4" class="subline" style="padding-bottom:1mm;">Item Discount: -${escapeHtml(item.discountDisplay)}</td></tr>`
          : '';
      return `
        <tr>
          <td colspan="4" class="item-title">${escapeHtml(item.productNameSnapshot)}</td>
        </tr>
        <tr>
          <td class="subline">(${escapeHtml(item.sizeSnapshot)} / ${escapeHtml(item.colorSnapshot)})</td>
          <td class="num">${item.quantity}</td>
          <td class="num">${escapeHtml(item.unitPriceDisplay)}</td>
          <td class="num"><strong>${escapeHtml(item.lineTotalDisplay)}</strong></td>
        </tr>
        ${discountLine}
      `;
    })
    .join('\n');

  const itemDiscRow =
    BigInt(sale.itemDiscountTotalPaisa) > 0n
      ? `<div class="row"><span>Item Discount:</span><span>-${escapeHtml(sale.itemDiscountTotalDisplay)}</span></div>`
      : '';
  const invDiscRow =
    BigInt(sale.invoiceDiscountPaisa) > 0n
      ? `<div class="row"><span>Invoice Discount:</span><span>-${escapeHtml(sale.invoiceDiscountDisplay)}</span></div>`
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
      font-size: ${paperWidthMm === 58 ? '7.8pt' : '8.8pt'};
      color: #000;
      background: #fff;
      padding: 2.5mm;
      line-height: 1.35;
    }
    .center { text-align: center; }
    .reprint {
      border: 1px dashed #000;
      padding: 1mm;
      margin-bottom: 1.5mm;
      font-weight: 700;
      text-align: center;
    }
    .double-line {
      border-top: 2.5px double #000;
      margin: 2mm 0;
    }
    .dashed-line {
      border-top: 1px dashed #000;
      margin: 1.8mm 0;
    }
    .brand-title-wrap {
      padding-top: 0.5mm;
      margin-bottom: 1mm;
    }
    .brand-poshak {
      font-family: 'Apple Chancery', 'Snell Roundhand', 'Brush Script MT', 'Monotype Corsiva', Georgia, 'Palatino Linotype', serif;
      font-size: ${paperWidthMm === 58 ? '22pt' : '27pt'};
      font-weight: 700;
      font-style: italic;
      letter-spacing: 0.01em;
      line-height: 0.95;
    }
    .brand-palace {
      font-family: Georgia, 'Times New Roman', serif;
      font-size: ${paperWidthMm === 58 ? '8.5pt' : '10pt'};
      font-weight: 700;
      letter-spacing: 0.34em;
      padding-left: 0.34em;
      text-transform: uppercase;
      margin-top: 0.4mm;
    }
    .brand-swoosh {
      display: block;
      margin: 0.6mm auto 1mm;
    }
    .shop-tagline {
      font-size: ${paperWidthMm === 58 ? '7.2pt' : '8.2pt'};
      font-weight: 700;
      letter-spacing: 0.04em;
      text-transform: uppercase;
      margin-bottom: 1mm;
    }
    .address-line {
      font-size: ${paperWidthMm === 58 ? '6.8pt' : '7.6pt'};
      color: #111;
      margin-bottom: 1mm;
    }
    .wa-row {
      display: flex;
      justify-content: center;
      align-items: center;
      flex-wrap: wrap;
      gap: 1.2mm;
      font-size: ${paperWidthMm === 58 ? '6.8pt' : '7.7pt'};
      font-weight: 700;
    }
    .wa-item {
      display: inline-flex;
      align-items: center;
      gap: 0.8mm;
      white-space: nowrap;
    }
    .wa-sep { opacity: 0.7; }
    .inline-icon {
      display: inline-block;
      vertical-align: middle;
      flex-shrink: 0;
    }
    .muted { font-size: ${paperWidthMm === 58 ? '7pt' : '7.6pt'}; color: #111; }
    .row { display: flex; justify-content: space-between; gap: 2mm; }
    .items-table { width: 100%; border-collapse: collapse; }
    .items-table th {
      font-size: ${paperWidthMm === 58 ? '7pt' : '7.8pt'};
      font-weight: 700;
      border-bottom: 1px dashed #000;
      padding-bottom: 1mm;
      text-align: left;
    }
    .items-table th.num, .items-table td.num { text-align: right; white-space: nowrap; }
    .items-table td { padding-top: 0.8mm; vertical-align: top; }
    .item-title { font-weight: 700; padding-top: 1.4mm !important; }
    .subline { font-size: ${paperWidthMm === 58 ? '6.8pt' : '7.4pt'}; color: #111; }
    .net-box {
      border-top: 1.5px solid #000;
      border-bottom: 1.5px solid #000;
      padding: 1.4mm 0;
      margin: 1.6mm 0;
      font-size: ${paperWidthMm === 58 ? '10.5pt' : '11.8pt'};
      font-weight: 700;
    }
    .total {
      font-size: ${paperWidthMm === 58 ? '10pt' : '11pt'};
      font-weight: 700;
    }
    .urdu-policy {
      font-family: 'Jameel Noori Nastaleeq', 'Noto Nastaliq Urdu', 'Segoe UI', Tahoma, Arial, sans-serif;
      font-size: ${paperWidthMm === 58 ? '8.8pt' : '9.8pt'};
      font-weight: 700;
      direction: rtl;
      unicode-bidi: isolate;
      margin-bottom: 1mm;
    }
    .social-block {
      margin-top: 1.2mm;
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 0.5mm;
    }
    .social-line {
      display: inline-flex;
      align-items: center;
      gap: 1mm;
      font-size: ${paperWidthMm === 58 ? '6.8pt' : '7.5pt'};
      font-weight: 600;
    }
  </style>
</head>
<body>
  ${isReprint ? '<div class="reprint">*** REPRINT ***</div>' : ''}
  <div class="center brand-title-wrap">
    ${
      shopName === 'PoShak Palace'
        ? `<div class="brand-poshak">PoShak</div>
           <svg class="brand-swoosh" width="${paperWidthMm === 58 ? 115 : 150}" height="12" viewBox="0 0 180 18" fill="none" xmlns="http://www.w3.org/2000/svg">
             <path d="M4 13C38 4 64 10 92 12C122 14 148 5 176 2C154 11 128 17 94 15C64 13 38 9 4 13Z" fill="#000"/>
             <path d="M84 15C116 18 148 14 174 7C150 13 118 14 84 15Z" fill="#000"/>
           </svg>
           <div class="brand-palace">PALACE</div>`
        : `<div class="brand-poshak">${escapeHtml(shopName)}</div>
           <svg class="brand-swoosh" width="${paperWidthMm === 58 ? 115 : 150}" height="12" viewBox="0 0 180 18" fill="none" xmlns="http://www.w3.org/2000/svg">
             <path d="M4 13C38 4 64 10 92 12C122 14 148 5 176 2C154 11 128 17 94 15C64 13 38 9 4 13Z" fill="#000"/>
           </svg>`
    }
    <div class="shop-tagline">${escapeHtml(shopTagline)}</div>
    <div class="address-line">${escapeHtml(fullAddress)}</div>
    ${phonesHtml ? `<div class="wa-row">${phonesHtml}</div>` : ''}
  </div>
  <div class="double-line"></div>

  <div class="row">
    <span>Invoice: <strong>${escapeHtml(sale.invoiceNo)}</strong></span>
    <span>Date: ${escapeHtml(dateStr)}</span>
  </div>
  <div class="row">
    <span>Customer: ${escapeHtml(sale.customerName || 'Walk-in')}</span>
    <span>Time: ${escapeHtml(timeStr)}</span>
  </div>

  <div class="dashed-line"></div>
  <table class="items-table">
    <thead>
      <tr>
        <th>Item</th>
        <th class="num">Qty</th>
        <th class="num">Rate</th>
        <th class="num">Total</th>
      </tr>
    </thead>
    <tbody>
      ${itemsHtml}
    </tbody>
  </table>

  <div class="dashed-line"></div>
  <div class="row"><span>Subtotal:</span><span>${escapeHtml(sale.subtotalDisplay)}</span></div>
  ${itemDiscRow}
  ${invDiscRow}

  <div class="row net-box">
    <span>NET PAYABLE:</span>
    <span>${escapeHtml(sale.grandTotalDisplay)}</span>
  </div>
  ${
    payment || BigInt(sale.creditAmountPaisa ?? 0) > 0n || BigInt(sale.advanceAppliedPaisa ?? 0) > 0n
      ? `
  ${payment ? `<div class="row"><span>Cash Received:</span><span>${escapeHtml(payment.amountReceivedDisplay)}</span></div>` : ''}
  ${payment ? `<div class="row"><span>Change Return:</span><span>${escapeHtml(payment.changeReturnedDisplay)}</span></div>` : ''}
  ${BigInt(sale.advanceAppliedPaisa ?? 0) > 0n ? `<div class="row"><span>Advance Applied:</span><span>${escapeHtml(sale.advanceAppliedDisplay)}</span></div>` : ''}
  ${BigInt(sale.initialRemainingDuePaisa ?? 0) > 0n ? `<div class="row total"><span>CREDIT / UDHAAR DUE:</span><span>${escapeHtml(sale.initialRemainingDueDisplay)}</span></div>` : ''}
  `
      : ''
  }

  <div class="double-line"></div>
  <div class="center">
    ${policyText ? `<div class="urdu-policy">${escapeHtml(policyText)}</div>` : ''}
    <div class="muted">${escapeHtml(footer)}</div>
    ${socialHtml ? `<div class="social-block">${socialHtml}</div>` : ''}
  </div>
  <div class="double-line"></div>
  <div class="center" style="font-size:${paperWidthMm === 58 ? '6.6pt' : '7.2pt'};margin-top:1mm;line-height:1.3;">
    <div>POS Developed by</div>
    <div style="font-weight:700;">www.codxpy.com</div>
  </div>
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
  } else if (salesReturn.settlementType === 'CUSTOMER_CREDIT') {
    settlementHtml = `<div class="row total"><span>ACCOUNT CREDIT</span><span>${escapeHtml(salesReturn.customerCreditDisplay)}</span></div>`;
  } else if (salesReturn.settlementType === 'MIXED_CREDIT_AND_CASH_REFUND') {
    settlementHtml = `
      <div class="row total"><span>ACCOUNT CREDIT</span><span>${escapeHtml(salesReturn.customerCreditDisplay)}</span></div>
      <div class="row total"><span>CASH REFUND</span><span>${escapeHtml(salesReturn.cashRefundDisplay)}</span></div>
    `;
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

function buildCustomerPaymentReceiptHtml({ payment, settings, paperWidthMm, isReprint }) {
  const shopName = settings['shop.name'] || 'POSHAK';
  const shopPhone = settings['shop.phone'] || '';
  const shopAddress = settings['shop.address'] || '';
  const shopCity = settings['shop.city'] || '';
  const footer = settings['receipt.footer'] || 'Thank you for shopping at POSHAK!';

  const allocHtml =
    payment.allocations.length > 0
      ? `
    <div class="divider"></div>
    <div style="font-weight:700;font-size:7.5pt;margin-bottom:1mm;">INVOICE ALLOCATIONS</div>
    ${payment.allocations
      .map(
        (a) =>
          `<div class="row"><span>${escapeHtml(a.invoiceNo || a.saleId)}</span><span>${escapeHtml(a.allocatedDisplay)}</span></div>`,
      )
      .join('\n')}
    `
      : '';

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Payment Receipt ${escapeHtml(payment.receiptNo)}</title>
  <style>
    @page { size: ${paperWidthMm}mm auto; margin: 0; }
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
    .reprint { border: 1px dashed #000; padding: 1mm; margin-bottom: 1.5mm; font-weight: 700; text-align: center; }
    .shop-name { font-size: ${paperWidthMm === 58 ? '11pt' : '13pt'}; font-weight: 700; }
    .muted { font-size: 7.5pt; color: #222; }
    .divider { border-top: 1px dashed #000; margin: 2mm 0; }
    .row { display: flex; justify-content: space-between; gap: 2mm; }
    .total { font-size: ${paperWidthMm === 58 ? '10pt' : '11pt'}; font-weight: 700; }
  </style>
</head>
<body>
  ${isReprint ? '<div class="reprint">*** REPRINT ***</div>' : ''}
  <div class="center">
    <div class="shop-name">${escapeHtml(shopName)}</div>
    ${shopAddress ? `<div class="muted">${escapeHtml(shopAddress)}${shopCity ? `, ${escapeHtml(shopCity)}` : ''}</div>` : ''}
    ${shopPhone ? `<div class="muted">Tel: ${escapeHtml(shopPhone)}</div>` : ''}
    <div class="muted" style="font-weight:700;margin-top:1mm;">CUSTOMER PAYMENT RECEIPT</div>
  </div>
  <div class="divider"></div>
  <div class="row"><span>Receipt No:</span><strong>${escapeHtml(payment.receiptNo)}</strong></div>
  <div class="row"><span>Customer:</span><span>${escapeHtml(payment.customerName)} (${escapeHtml(payment.customerCode)})</span></div>
  <div class="row"><span>Date:</span><span>${escapeHtml(new Date(payment.receivedAt).toLocaleString())}</span></div>
  <div class="row"><span>Received By:</span><span>${escapeHtml(payment.actorName)}</span></div>
  <div class="divider"></div>
  <div class="row total"><span>PAYMENT AMOUNT</span><span>${escapeHtml(payment.amountDisplay)}</span></div>
  <div class="row"><span>Cash Tendered</span><span>${escapeHtml(payment.cashTenderedDisplay)}</span></div>
  <div class="row"><span>Change Returned</span><span>${escapeHtml(payment.changeReturnedDisplay)}</span></div>
  ${BigInt(payment.unallocatedPaisa) > 0n ? `<div class="row"><span>Stored as Advance</span><span>${escapeHtml(payment.unallocatedDisplay)}</span></div>` : ''}
  ${allocHtml}
  <div class="divider"></div>
  <div class="center muted">${escapeHtml(footer)}</div>
</body>
</html>`;
}

const printPaymentReceiptSchema = z.object({
  paymentId: z.string().trim().min(1),
  isReprint: z.boolean().optional().default(false),
  paperWidthMm: z.union([z.literal(58), z.literal(80)]).optional(),
  printerName: z.string().trim().max(150).optional(),
});

async function printCustomerPaymentReceipt(prisma, input, deps) {
  const parsed = printPaymentReceiptSchema.parse(input);
  const payment = await getCustomerPayment(prisma, { id: parsed.paymentId });
  const settingsList = await listSettings(prisma);
  const settings = Object.fromEntries(settingsList.map((s) => [s.key, s.value]));
  const paperWidthMm =
    parsed.paperWidthMm ?? (settings['receipt.paperWidthMm'] === '58' ? 58 : 80);
  const requestedPrinter = (parsed.printerName ?? settings['receipt.printerName'] ?? '').trim();

  return runReceiptPrintJob(
    {
      html: buildCustomerPaymentReceiptHtml({
        payment,
        settings,
        paperWidthMm,
        isReprint: parsed.isReprint,
      }),
      docNo: payment.receiptNo,
      paperWidthMm,
      isReprint: parsed.isReprint,
      requestedPrinter,
    },
    deps,
  );
}

function buildCustomerStatementHtml({ statement, settings }) {
  const shopName = settings['shop.name'] || 'POSHAK';
  const rowsHtml = statement.items
    .map(
      (e) => `
      <tr>
        <td>${escapeHtml(new Date(e.occurredAt).toLocaleString())}</td>
        <td>${escapeHtml(e.description)}</td>
        <td style="text-align:right;">${escapeHtml(e.debitDisplay)}</td>
        <td style="text-align:right;">${escapeHtml(e.creditDisplay)}</td>
        <td style="text-align:right;">${escapeHtml(e.runningBalanceDisplay)} ${escapeHtml(e.balanceDirection)}</td>
      </tr>
    `,
    )
    .join('\n');

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Customer Statement ${escapeHtml(statement.customer.customerCode)}</title>
  <style>
    body { font-family: Arial, sans-serif; font-size: 10pt; color: #000; padding: 12mm; }
    table { width: 100%; border-collapse: collapse; margin-top: 4mm; }
    th, td { border: 1px solid #333; padding: 2mm; font-size: 9pt; }
    th { background: #f2f2f2; text-align: left; }
  </style>
</head>
<body>
  <h2>${escapeHtml(shopName)} — Customer Account Statement</h2>
  <div><strong>Customer:</strong> ${escapeHtml(statement.customer.name)} (${escapeHtml(statement.customer.customerCode)})</div>
  <div><strong>Opening Balance:</strong> ${escapeHtml(statement.openingBalanceDisplay)} | <strong>Total Debits:</strong> ${escapeHtml(statement.totalDebitsDisplay)} | <strong>Total Credits:</strong> ${escapeHtml(statement.totalCreditsDisplay)} | <strong>Closing Balance:</strong> ${escapeHtml(statement.closingBalanceDisplay)}</div>
  <table>
    <thead>
      <tr><th>Date</th><th>Description</th><th>Debit</th><th>Credit</th><th>Balance</th></tr>
    </thead>
    <tbody>${rowsHtml}</tbody>
  </table>
</body>
</html>`;
}

const printStatementSchema = z.object({
  customerId: z.string().trim().min(1),
  fromDate: z.string().datetime().optional(),
  toDate: z.string().datetime().optional(),
  printerName: z.string().trim().max(150).optional(),
});

async function printCustomerStatement(prisma, input, deps) {
  const parsed = printStatementSchema.parse(input);
  const statement = await listCustomerLedger(prisma, {
    customerId: parsed.customerId,
    fromDate: parsed.fromDate,
    toDate: parsed.toDate,
    limit: 200,
  });
  const settingsList = await listSettings(prisma);
  const settings = Object.fromEntries(settingsList.map((s) => [s.key, s.value]));
  const requestedPrinter = (parsed.printerName ?? settings['receipt.printerName'] ?? '').trim();

  return runReceiptPrintJob(
    {
      html: buildCustomerStatementHtml({ statement, settings }),
      docNo: statement.customer.customerCode,
      paperWidthMm: 80,
      isReprint: false,
      requestedPrinter,
    },
    deps,
  );
}

function buildSupplierPaymentReceiptHtml({ payment, settings, paperWidthMm, isReprint }) {
  const shopName = settings['shop.name'] || 'POSHAK';
  const shopPhone = settings['shop.phone'] || '';
  const shopAddress = settings['shop.address'] || '';
  const shopCity = settings['shop.city'] || '';
  const footer = settings['receipt.footer'] || 'POSHAK Supplier Payment Voucher';

  const allocHtml =
    payment.allocations.length > 0
      ? `
    <div class="divider"></div>
    <div style="font-weight:700;font-size:7.5pt;margin-bottom:1mm;">INVOICE ALLOCATIONS</div>
    ${payment.allocations
      .map(
        (a) =>
          `<div class="row"><span>${escapeHtml(a.invoiceNo || a.purchaseInvoiceId)}</span><span>${escapeHtml(a.allocatedDisplay)}</span></div>`,
      )
      .join('\n')}
    `
      : '';

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Supplier Payment ${escapeHtml(payment.paymentNo)}</title>
  <style>
    @page { size: ${paperWidthMm}mm auto; margin: 0; }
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
    .reprint { border: 1px dashed #000; padding: 1mm; margin-bottom: 1.5mm; font-weight: 700; text-align: center; }
    .shop-name { font-size: ${paperWidthMm === 58 ? '11pt' : '13pt'}; font-weight: 700; }
    .muted { font-size: 7.5pt; color: #222; }
    .divider { border-top: 1px dashed #000; margin: 2mm 0; }
    .row { display: flex; justify-content: space-between; gap: 2mm; }
    .total { font-size: ${paperWidthMm === 58 ? '10pt' : '11pt'}; font-weight: 700; }
  </style>
</head>
<body>
  ${isReprint ? '<div class="reprint">*** REPRINT ***</div>' : ''}
  <div class="center">
    <div class="shop-name">${escapeHtml(shopName)}</div>
    ${shopAddress ? `<div class="muted">${escapeHtml(shopAddress)}${shopCity ? `, ${escapeHtml(shopCity)}` : ''}</div>` : ''}
    ${shopPhone ? `<div class="muted">Tel: ${escapeHtml(shopPhone)}</div>` : ''}
    <div class="muted" style="font-weight:700;margin-top:1mm;">SUPPLIER PAYMENT VOUCHER</div>
  </div>
  <div class="divider"></div>
  <div class="row"><span>Payment No:</span><strong>${escapeHtml(payment.paymentNo)}</strong></div>
  <div class="row"><span>Supplier:</span><span>${escapeHtml(payment.supplierName || '')}${payment.supplierCode ? ` (${escapeHtml(payment.supplierCode)})` : ''}</span></div>
  <div class="row"><span>Method:</span><span>${escapeHtml(payment.method)}</span></div>
  ${payment.referenceNo ? `<div class="row"><span>Ref:</span><span>${escapeHtml(payment.referenceNo)}</span></div>` : ''}
  <div class="row"><span>Date:</span><span>${escapeHtml(new Date(payment.paidAt).toLocaleString())}</span></div>
  <div class="row"><span>Recorded By:</span><span>${escapeHtml(payment.actorName)}</span></div>
  <div class="divider"></div>
  <div class="row total"><span>PAID AMOUNT</span><span>${escapeHtml(payment.amountDisplay)}</span></div>
  ${BigInt(payment.unallocatedPaisa) > 0n ? `<div class="row"><span>Stored as Advance</span><span>${escapeHtml(payment.unallocatedDisplay)}</span></div>` : ''}
  ${allocHtml}
  <div class="divider"></div>
  <div class="center muted">${escapeHtml(footer)}</div>
</body>
</html>`;
}

async function printSupplierPaymentReceipt(prisma, input, deps) {
  const parsed = printPaymentReceiptSchema.parse(input);
  const payment = await getSupplierPayment(prisma, { id: parsed.paymentId });
  const settingsList = await listSettings(prisma);
  const settings = Object.fromEntries(settingsList.map((s) => [s.key, s.value]));
  const paperWidthMm =
    parsed.paperWidthMm ?? (settings['receipt.paperWidthMm'] === '58' ? 58 : 80);
  const requestedPrinter = (parsed.printerName ?? settings['receipt.printerName'] ?? '').trim();

  return runReceiptPrintJob(
    {
      html: buildSupplierPaymentReceiptHtml({
        payment,
        settings,
        paperWidthMm,
        isReprint: parsed.isReprint,
      }),
      docNo: payment.paymentNo,
      paperWidthMm,
      isReprint: parsed.isReprint,
      requestedPrinter,
    },
    deps,
  );
}

function buildSupplierStatementHtml({ statement, settings }) {
  const shopName = settings['shop.name'] || 'POSHAK';
  const rowsHtml = statement.items
    .map(
      (e) => `
      <tr>
        <td>${escapeHtml(new Date(e.occurredAt).toLocaleDateString())}</td>
        <td>${escapeHtml(e.description)}</td>
        <td class="num">${BigInt(e.debitPaisa) > 0n ? escapeHtml(e.debitDisplay) : '-'}</td>
        <td class="num">${BigInt(e.creditPaisa) > 0n ? escapeHtml(e.creditDisplay) : '-'}</td>
        <td class="num">${escapeHtml(e.runningPayableDisplay)}</td>
      </tr>`,
    )
    .join('\n');

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Supplier Statement ${escapeHtml(statement.supplier.supplierCode || statement.supplier.id)}</title>
  <style>
    @page { size: A4; margin: 12mm; }
    body { font-family: Arial, Helvetica, sans-serif; font-size: 9pt; color: #000; }
    h1 { font-size: 14pt; margin-bottom: 2mm; }
    .meta { margin-bottom: 4mm; font-size: 8.5pt; }
    table { width: 100%; border-collapse: collapse; margin-top: 3mm; }
    th, td { border-bottom: 1px solid #ccc; padding: 1.5mm; text-align: left; }
    .num { text-align: right; white-space: nowrap; }
    .summary { margin-top: 4mm; font-weight: 700; }
  </style>
</head>
<body>
  <h1>${escapeHtml(shopName)} — Supplier Statement</h1>
  <div class="meta">
    <div><strong>Supplier:</strong> ${escapeHtml(statement.supplier.name)} ${statement.supplier.supplierCode ? `(${escapeHtml(statement.supplier.supplierCode)})` : ''}</div>
    ${statement.supplier.phone ? `<div><strong>Phone:</strong> ${escapeHtml(statement.supplier.phone)}</div>` : ''}
    <div><strong>Opening Balance:</strong> ${escapeHtml(statement.openingBalanceDisplay)}</div>
  </div>
  <table>
    <thead>
      <tr>
        <th>Date</th>
        <th>Description</th>
        <th class="num">Debit (Paid/Credit)</th>
        <th class="num">Credit (Invoice)</th>
        <th class="num">Payable</th>
      </tr>
    </thead>
    <tbody>
      ${rowsHtml || '<tr><td colspan="5">No transactions in selected period.</td></tr>'}
    </tbody>
  </table>
  <div class="summary">
    <div>Closing Payable Balance: ${escapeHtml(statement.closingBalanceDisplay)}</div>
    <div>Available Advance: ${escapeHtml(statement.currentSummary.availableAdvanceDisplay)}</div>
    <div>Available Return Credit: ${escapeHtml(statement.currentSummary.availableReturnCreditDisplay)}</div>
  </div>
</body>
</html>`;
}

const printSupplierStatementSchema = z.object({
  supplierId: z.string().trim().min(1),
  fromDate: z.string().datetime().optional(),
  toDate: z.string().datetime().optional(),
  printerName: z.string().trim().max(150).optional(),
});

async function printSupplierStatement(prisma, input, deps) {
  const parsed = printSupplierStatementSchema.parse(input);
  const statement = await listSupplierLedger(prisma, {
    supplierId: parsed.supplierId,
    fromDate: parsed.fromDate,
    toDate: parsed.toDate,
    limit: 200,
  });
  const settingsList = await listSettings(prisma);
  const settings = Object.fromEntries(settingsList.map((s) => [s.key, s.value]));
  const requestedPrinter = (parsed.printerName ?? settings['receipt.printerName'] ?? '').trim();

  return runReceiptPrintJob(
    {
      html: buildSupplierStatementHtml({ statement, settings }),
      docNo: statement.supplier.supplierCode || statement.supplier.id,
      paperWidthMm: 80,
      isReprint: false,
      requestedPrinter,
    },
    deps,
  );
}

function buildProfitLossReportHtml({ report, settings }) {
  const shopName = settings['shop.name'] || 'POSHAK';
  const shopPhone = settings['shop.phone'] || '';
  const shopAddress = settings['shop.address'] || '';
  const shopCity = settings['shop.city'] || '';

  const unknownHtml = report.hasUnknownCostExclusion
    ? `<div class="warn">
        <strong>Unknown-Cost Inventory Disclosure:</strong>
        Sold: ${report.unknownCostUnitsSold} unit(s),
        Exchange Issued: ${report.unknownCostUnitsExchangeIssued} unit(s),
        Saleable Returned: ${report.unknownCostUnitsSaleableReturned} unit(s).
        Exact purchase cost of these units is excluded from Net Known COGS.
      </div>`
    : `<div class="muted">Unknown-Cost Units: 0 sold, 0 exchange-issued, 0 saleable-returned (100% known FIFO cost).</div>`;

  const expenseRowsHtml =
    report.expensesByCategory.length > 0
      ? report.expensesByCategory
          .map(
            (c) => `
          <tr>
            <td>${escapeHtml(c.categoryName)}</td>
            <td class="num">${c.count}</td>
            <td class="num">${escapeHtml(c.totalDisplay)}</td>
          </tr>`,
          )
          .join('\n')
      : '<tr><td colspan="3">No active operating expenses in this period.</td></tr>';

  const yearlyTableHtml =
    Array.isArray(report.monthlyBreakdown) && report.monthlyBreakdown.length > 0
      ? `
      <h2>Monthly Breakdown (${escapeHtml(String(report.period.year))})</h2>
      <table>
        <thead>
          <tr>
            <th>Month</th>
            <th class="num">Sales</th>
            <th class="num">Returns</th>
            <th class="num">Net Revenue</th>
            <th class="num">COGS</th>
            <th class="num">Gross Profit</th>
            <th class="num">Expenses</th>
            <th class="num">Net Profit</th>
          </tr>
        </thead>
        <tbody>
          ${report.monthlyBreakdown
            .map(
              (m) => `
            <tr>
              <td>${escapeHtml(m.monthName)}</td>
              <td class="num">${escapeHtml(m.grossSalesDisplay)}</td>
              <td class="num">${escapeHtml(m.salesReturnsDisplay)}</td>
              <td class="num">${escapeHtml(m.netRevenueDisplay)}</td>
              <td class="num">${escapeHtml(m.netKnownCogsDisplay)}</td>
              <td class="num">${escapeHtml(m.grossProfitDisplay)}</td>
              <td class="num">${escapeHtml(m.operatingExpensesDisplay)}</td>
              <td class="num"><strong>${escapeHtml(m.netProfitDisplay)}</strong></td>
            </tr>`,
            )
            .join('\n')}
          <tr class="total-row">
            <td><strong>Annual Total</strong></td>
            <td class="num"><strong>${escapeHtml(report.grossEligibleRevenueDisplay)}</strong></td>
            <td class="num"><strong>${escapeHtml(report.salesReturnsDisplay)}</strong></td>
            <td class="num"><strong>${escapeHtml(report.netRevenueDisplay)}</strong></td>
            <td class="num"><strong>${escapeHtml(report.netKnownCogsDisplay)}</strong></td>
            <td class="num"><strong>${escapeHtml(report.grossProfitDisplay)}</strong></td>
            <td class="num"><strong>${escapeHtml(report.operatingExpensesDisplay)}</strong></td>
            <td class="num"><strong>${escapeHtml(report.netProfitDisplay)}</strong></td>
          </tr>
        </tbody>
      </table>`
      : '';

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Profit &amp; Loss Report — ${escapeHtml(report.period.label)}</title>
  <style>
    @page { size: A4; margin: 12mm; }
    body { font-family: Arial, Helvetica, sans-serif; font-size: 9.5pt; color: #000; }
    h1 { font-size: 15pt; margin-bottom: 2mm; }
    h2 { font-size: 11pt; margin-top: 5mm; margin-bottom: 2mm; border-bottom: 1px solid #333; padding-bottom: 1mm; }
    .meta { font-size: 8.5pt; color: #333; margin-bottom: 4mm; }
    .muted { font-size: 8.5pt; color: #444; margin-top: 2mm; }
    .warn { border: 1px solid #b45309; background: #fffbeb; padding: 2mm 3mm; margin: 3mm 0; font-size: 8.5pt; }
    table { width: 100%; border-collapse: collapse; margin-top: 2mm; }
    th, td { border-bottom: 1px solid #ddd; padding: 1.8mm 2mm; text-align: left; }
    .num { text-align: right; white-space: nowrap; }
    .total-row td { border-top: 1.5px solid #000; border-bottom: 1.5px solid #000; background: #f8fafc; }
  </style>
</head>
<body>
  <h1>${escapeHtml(shopName)} — Profit &amp; Loss Statement</h1>
  <div class="meta">
    ${shopAddress ? `<div>${escapeHtml(shopAddress)}${shopCity ? `, ${escapeHtml(shopCity)}` : ''}${shopPhone ? ` · Tel: ${escapeHtml(shopPhone)}` : ''}</div>` : ''}
    <div><strong>Reporting Period:</strong> ${escapeHtml(report.period.label)} (${escapeHtml(report.period.startDate)} to ${escapeHtml(report.period.endDate)}) · Timezone: ${escapeHtml(report.period.timeZone)}</div>
    <div><strong>Generated:</strong> ${escapeHtml(new Date(report.generatedAt).toLocaleString())}</div>
  </div>

  <h2>Profit &amp; Loss Summary</h2>
  <table>
    <tbody>
      <tr><td>POS Sales Revenue (${report.saleCount} sales)</td><td class="num">${escapeHtml(report.posSalesRevenueDisplay)}</td></tr>
      <tr><td>Exchange Replacement Revenue (${report.exchangeCount} exchanges)</td><td class="num">${escapeHtml(report.exchangeReplacementRevenueDisplay)}</td></tr>
      <tr><td>Less: Sales Returns (${report.returnCount} returns/exchanges)</td><td class="num">−${escapeHtml(report.salesReturnsDisplay)}</td></tr>
      <tr class="total-row"><td><strong>Net Revenue</strong></td><td class="num"><strong>${escapeHtml(report.netRevenueDisplay)}</strong></td></tr>
      <tr><td>Original Sales FIFO COGS</td><td class="num">${escapeHtml(report.posSalesKnownCogsDisplay)}</td></tr>
      <tr><td>Exchange Replacement FIFO COGS</td><td class="num">${escapeHtml(report.exchangeReplacementKnownCogsDisplay)}</td></tr>
      <tr><td>Less: Saleable Returned Stock Cost Restored</td><td class="num">−${escapeHtml(report.saleableReturnedKnownCogsDisplay)}</td></tr>
      <tr class="total-row"><td><strong>Net Known COGS</strong></td><td class="num"><strong>${escapeHtml(report.netKnownCogsDisplay)}</strong></td></tr>
      <tr class="total-row"><td><strong>Gross Profit</strong> (Margin: ${report.grossMarginPct !== null ? `${escapeHtml(report.grossMarginPct)}%` : 'N/A'})</td><td class="num"><strong>${escapeHtml(report.grossProfitDisplay)}</strong></td></tr>
      <tr><td>Less: Operating Expenses (${report.expenseCount} active expenses)</td><td class="num">−${escapeHtml(report.operatingExpensesDisplay)}</td></tr>
      <tr class="total-row"><td><strong>Net Profit</strong></td><td class="num"><strong>${escapeHtml(report.netProfitDisplay)}</strong></td></tr>
    </tbody>
  </table>

  ${unknownHtml}

  <div class="muted">
    Informational Memos (already reflected above, not deducted again):
    Total Discounts Given: ${escapeHtml(report.totalDiscountsGivenDisplay)} ·
    Damaged/Defective Returned Cost Retained in COGS: ${escapeHtml(report.damagedReturnedCostDisplay)} ·
    Damaged Stock Written Off in Period: ${escapeHtml(report.damagedWriteOffMemoDisplay)}
  </div>

  <h2>Operating Expenses by Category</h2>
  <table>
    <thead>
      <tr>
        <th>Category</th>
        <th class="num">Entries</th>
        <th class="num">Amount</th>
      </tr>
    </thead>
    <tbody>
      ${expenseRowsHtml}
      <tr class="total-row">
        <td><strong>Total Operating Expenses</strong></td>
        <td class="num"><strong>${report.expenseCount}</strong></td>
        <td class="num"><strong>${escapeHtml(report.operatingExpensesDisplay)}</strong></td>
      </tr>
    </tbody>
  </table>

  ${yearlyTableHtml}
</body>
</html>`;
}

const printProfitLossSchema = z.object({
  mode: z
    .enum([
      'TODAY',
      'YESTERDAY',
      'SINGLE_DATE',
      'THIS_WEEK',
      'PREVIOUS_WEEK',
      'THIS_MONTH',
      'PREVIOUS_MONTH',
      'MONTH',
      'THIS_YEAR',
      'PREVIOUS_YEAR',
      'YEAR',
      'CUSTOM',
    ])
    .optional(),
  date: z.string().trim().optional(),
  year: z.number().int().min(2000).max(2100).optional(),
  month: z.number().int().min(1).max(12).optional(),
  fromDate: z.string().trim().optional(),
  toDate: z.string().trim().optional(),
  printerName: z.string().trim().max(150).optional(),
});

async function printProfitLossReport(prisma, input, deps) {
  const parsed = printProfitLossSchema.parse(input ?? {});
  const report = await getProfitAndLossReport(prisma, {
    mode: parsed.mode,
    date: parsed.date,
    year: parsed.year,
    month: parsed.month,
    fromDate: parsed.fromDate,
    toDate: parsed.toDate,
  });
  const settingsList = await listSettings(prisma);
  const settings = Object.fromEntries(settingsList.map((s) => [s.key, s.value]));
  const requestedPrinter = (parsed.printerName ?? settings['receipt.printerName'] ?? '').trim();

  return runReceiptPrintJob(
    {
      html: buildProfitLossReportHtml({ report, settings }),
      docNo: `PNL-${report.period.startDate}-${report.period.endDate}`,
      paperWidthMm: 80,
      isReprint: false,
      requestedPrinter,
    },
    deps,
  );
}

function buildStockReportHtml({ report, settings }) {
  const shopName = settings['shop.name'] || 'POSHAK';
  const shopPhone = settings['shop.phone'] || '';
  const shopAddress = settings['shop.address'] || '';
  const shopCity = settings['shop.city'] || '';

  const designRows = (report.byDesign ?? [])
    .map(
      (d) => `
      <tr>
        <td>${escapeHtml(d.designName)} <span style="color:#555">(${escapeHtml(d.designCode)})</span></td>
        <td class="num">${d.variantCount}</td>
        <td class="num">${d.totalUnits}</td>
        <td class="num">${d.unknownCostUnits}</td>
        <td class="num">${escapeHtml(d.fifoCostValuationDisplay)}</td>
        <td class="num">${escapeHtml(d.retailValuationDisplay)}</td>
      </tr>`,
    )
    .join('\n');

  const lowRows = report.lowStockItems
    .slice(0, 50)
    .map(
      (i) => `
      <tr>
        <td><code>${escapeHtml(i.sku)}</code></td>
        <td>${escapeHtml(i.designName)} (${escapeHtml(i.sizeName)}/${escapeHtml(i.colorName)})</td>
        <td class="num">${i.remainingQty}</td>
        <td class="num">${i.threshold}</td>
        <td>${escapeHtml(i.severity)}</td>
      </tr>`,
    )
    .join('\n');

  const deadRows = report.deadStockItems
    .slice(0, 50)
    .map(
      (d) => `
      <tr>
        <td><code>${escapeHtml(d.sku)}</code></td>
        <td>${escapeHtml(d.designName)} (${escapeHtml(d.sizeName)}/${escapeHtml(d.colorName)})</td>
        <td class="num">${d.remainingQty}</td>
        <td class="num">${d.daysIdle}d</td>
        <td class="num">${escapeHtml(d.fifoCostValuationDisplay)}</td>
      </tr>`,
    )
    .join('\n');

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Stock &amp; Valuation Report</title>
  <style>
    @page { size: A4; margin: 12mm; }
    body { font-family: Arial, Helvetica, sans-serif; font-size: 9pt; color: #000; }
    h1 { font-size: 15pt; margin-bottom: 2mm; }
    h2 { font-size: 10.5pt; margin-top: 5mm; margin-bottom: 2mm; border-bottom: 1px solid #333; padding-bottom: 1mm; }
    .meta { font-size: 8.5pt; color: #333; margin-bottom: 3mm; }
    .warn { border: 1px solid #b45309; background: #fffbeb; padding: 2mm 3mm; margin: 3mm 0; font-size: 8.5pt; }
    table { width: 100%; border-collapse: collapse; margin-top: 2mm; }
    th, td { border-bottom: 1px solid #ddd; padding: 1.5mm 2mm; text-align: left; }
    .num { text-align: right; white-space: nowrap; }
    .total-row td { border-top: 1.5px solid #000; border-bottom: 1.5px solid #000; background: #f8fafc; }
  </style>
</head>
<body>
  <h1>${escapeHtml(shopName)} — Stock &amp; FIFO Valuation Report</h1>
  <div class="meta">
    ${shopAddress ? `<div>${escapeHtml(shopAddress)}${shopCity ? `, ${escapeHtml(shopCity)}` : ''}${shopPhone ? ` · Tel: ${escapeHtml(shopPhone)}` : ''}</div>` : ''}
    <div><strong>Generated:</strong> ${escapeHtml(new Date(report.generatedAt).toLocaleString())} · Timezone: ${escapeHtml(report.timeZone)} · Dead Stock Threshold: ${report.deadStockDays} days</div>
  </div>

  <h2>Inventory Valuation Summary</h2>
  <table>
    <tbody>
      <tr><td>Total Sellable Stock Units</td><td class="num"><strong>${report.summary.totalStockUnits} pcs</strong></td></tr>
      <tr><td>Known-Cost FIFO Valuation (${report.summary.totalKnownCostUnits} pcs)</td><td class="num"><strong>${escapeHtml(report.summary.fifoCostValuationDisplay)}</strong></td></tr>
      <tr><td>Unknown-Cost Stock Units</td><td class="num"><strong>${report.summary.totalUnknownCostUnits} pcs</strong></td></tr>
      <tr><td>Estimated Retail Value</td><td class="num"><strong>${escapeHtml(report.summary.retailValuationDisplay)}</strong></td></tr>
      <tr><td>Low-Stock / Out-of-Stock Variants</td><td class="num">${report.summary.lowStockCount} low (${report.summary.outOfStockCount} out of stock)</td></tr>
      <tr><td>Dead Stock (&ge; ${report.deadStockDays} days idle)</td><td class="num">${report.summary.deadStockUnits} pcs (${escapeHtml(report.summary.deadStockFifoValueDisplay)})</td></tr>
      <tr><td>Quarantined Damaged Stock (Non-Sellable)</td><td class="num">${report.summary.quarantinedDamagedUnits} pcs (${escapeHtml(report.summary.quarantinedDamagedCostDisplay)})</td></tr>
    </tbody>
  </table>

  ${
    report.summary.totalUnknownCostUnits > 0
      ? `<div class="warn"><strong>Unknown-Cost Disclosure:</strong> ${report.summary.totalUnknownCostUnits} unit(s) across ${report.unknownCostBatches.length} batch(es) have UNKNOWN purchase cost and are excluded from Known FIFO Valuation.</div>`
      : ''
  }

  <h2>Valuation by Design</h2>
  <table>
    <thead>
      <tr>
        <th>Design</th>
        <th class="num">Variants</th>
        <th class="num">Units</th>
        <th class="num">Unknown Cost</th>
        <th class="num">FIFO Cost Value</th>
        <th class="num">Retail Value</th>
      </tr>
    </thead>
    <tbody>
      ${designRows || '<tr><td colspan="6">No active designs in stock.</td></tr>'}
      <tr class="total-row">
        <td><strong>Total</strong></td>
        <td class="num"><strong>${report.summary.activeVariantCount}</strong></td>
        <td class="num"><strong>${report.summary.totalStockUnits}</strong></td>
        <td class="num"><strong>${report.summary.totalUnknownCostUnits}</strong></td>
        <td class="num"><strong>${escapeHtml(report.summary.fifoCostValuationDisplay)}</strong></td>
        <td class="num"><strong>${escapeHtml(report.summary.retailValuationDisplay)}</strong></td>
      </tr>
    </tbody>
  </table>

  <h2>Low-Stock &amp; Out-of-Stock Alerts (${report.lowStockItems.length})</h2>
  <table>
    <thead>
      <tr>
        <th>SKU</th>
        <th>Item</th>
        <th class="num">Stock</th>
        <th class="num">Threshold</th>
        <th>Status</th>
      </tr>
    </thead>
    <tbody>
      ${lowRows || '<tr><td colspan="5">No low-stock variants.</td></tr>'}
    </tbody>
  </table>

  <h2>Dead Stock (&ge; ${report.deadStockDays} Days Idle — ${report.deadStockItems.length})</h2>
  <table>
    <thead>
      <tr>
        <th>SKU</th>
        <th>Item</th>
        <th class="num">Units</th>
        <th class="num">Idle Days</th>
        <th class="num">Tied-Up FIFO Cost</th>
      </tr>
    </thead>
    <tbody>
      ${deadRows || '<tr><td colspan="5">No dead stock detected.</td></tr>'}
    </tbody>
  </table>
</body>
</html>`;
}

const printStockReportSchema = z.object({
  designId: z.string().trim().min(1).optional(),
  categoryId: z.string().trim().min(1).optional(),
  search: z.string().trim().max(120).optional(),
  deadStockDays: z.number().int().min(1).max(3650).optional(),
  printerName: z.string().trim().max(150).optional(),
});

async function printStockReport(prisma, input, deps) {
  const parsed = printStockReportSchema.parse(input ?? {});
  const report = await getStockReport(prisma, {
    designId: parsed.designId,
    categoryId: parsed.categoryId,
    search: parsed.search,
    deadStockDays: parsed.deadStockDays,
  });
  const settingsList = await listSettings(prisma);
  const settings = Object.fromEntries(settingsList.map((s) => [s.key, s.value]));
  const requestedPrinter = (parsed.printerName ?? settings['receipt.printerName'] ?? '').trim();

  return runReceiptPrintJob(
    {
      html: buildStockReportHtml({ report, settings }),
      docNo: `STOCK-${report.generatedAt.slice(0, 10)}`,
      paperWidthMm: 80,
      isReprint: false,
      requestedPrinter,
    },
    deps,
  );
}

module.exports = {
  buildReceiptHtml,
  buildReturnReceiptHtml,
  buildCustomerPaymentReceiptHtml,
  buildCustomerStatementHtml,
  buildSupplierPaymentReceiptHtml,
  buildSupplierStatementHtml,
  buildProfitLossReportHtml,
  buildStockReportHtml,
  printSaleReceipt,
  printReturnReceipt,
  printCustomerPaymentReceipt,
  printCustomerStatement,
  printSupplierPaymentReceipt,
  printSupplierStatement,
  printProfitLossReport,
  printStockReport,
};
