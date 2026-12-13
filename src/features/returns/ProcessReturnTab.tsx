import { useCallback, useEffect, useMemo, useState } from 'react';
import { Plus, Printer, RotateCcw, Search, Trash2 } from 'lucide-react';
import { Badge } from '../../components/ui/Badge';
import { Card } from '../../components/ui/Card';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog';
import type {
  AuditCursor,
  InventoryItem,
  RefundSettlementMode,
  ReturnCondition,
  ReturnType,
  SaleRecord,
  SaleReturnContext,
  SalesReturnRecord,
} from '../../types/ipc';

function parsePkrToPaisaSafe(raw: string): bigint | null {
  const cleaned = raw.trim().replace(/,/g, '');
  if (cleaned === '') return 0n;
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(cleaned);
  if (!match) return null;
  const whole = BigInt(match[1]);
  const frac = BigInt((match[2] ?? '').padEnd(2, '0'));
  return whole * 100n + frac;
}

function formatPaisa(paisa: bigint): string {
  const neg = paisa < 0n;
  const abs = neg ? -paisa : paisa;
  const whole = abs / 100n;
  const frac = abs % 100n;
  const formattedWhole = whole.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${neg ? '-' : ''}Rs ${formattedWhole}${frac > 0n ? `.${frac.toString().padStart(2, '0')}` : ''}`;
}

interface ReturnSelectionState {
  quantity: number;
  condition: ReturnCondition;
}

interface ReplacementDraftLine {
  variantId: string;
  sku: string;
  label: string;
  unitPricePaisa: bigint;
  availableQty: number;
  quantity: number;
  discountPkr: string;
}

export function ProcessReturnTab() {
  const [invoiceSearch, setInvoiceSearch] = useState('');
  const [recentSales, setRecentSales] = useState<SaleRecord[]>([]);
  const [saleCtx, setSaleCtx] = useState<SaleReturnContext | null>(null);
  const [lookupLoading, setLookupLoading] = useState(false);
  const [lookupError, setLookupError] = useState<string | null>(null);

  const [mode, setMode] = useState<ReturnType>('RETURN');
  const [selections, setSelections] = useState<Record<string, ReturnSelectionState>>({});
  const [reason, setReason] = useState('');
  const [notes, setNotes] = useState('');
  const [cashReceivedPkr, setCashReceivedPkr] = useState('');
  const [refundSettlementMode, setRefundSettlementMode] =
    useState<RefundSettlementMode>('AUTO_CREDIT_THEN_CASH');
  const [customerCreditPkr, setCustomerCreditPkr] = useState('');

  // Exchange replacement state
  const [barcodeInput, setBarcodeInput] = useState('');
  const [replacementSearch, setReplacementSearch] = useState('');
  const [inventoryItems, setInventoryItems] = useState<InventoryItem[]>([]);
  const [invNextCursor, setInvNextCursor] = useState<AuditCursor | null>(null);
  const [loadingMoreInv, setLoadingMoreInv] = useState(false);
  const [selectedVariantId, setSelectedVariantId] = useState('');
  const [replacementLines, setReplacementLines] = useState<ReplacementDraftLine[]>([]);
  const [exchangeLookupError, setExchangeLookupError] = useState<string | null>(null);

  // Submission & printing state
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [pendingRequestId, setPendingRequestId] = useState<string | null>(null);

  const [completedReturn, setCompletedReturn] = useState<SalesReturnRecord | null>(null);
  const [printing, setPrinting] = useState(false);
  const [printStatus, setPrintStatus] = useState<string | null>(null);
  const [printError, setPrintError] = useState<string | null>(null);

  const loadReplacementInventory = useCallback(
    async (searchTerm: string, cursor?: AuditCursor | null) => {
      if (!window.poshak?.inventory) return;
      if (cursor) setLoadingMoreInv(true);
      try {
        const invRes = await window.poshak.inventory.list({
          limit: 100,
          stockFilter: 'in_stock',
          search: searchTerm.trim() || undefined,
          cursor: cursor ?? undefined,
        });
        if (invRes.ok) {
          setInventoryItems((prev) =>
            cursor ? [...prev, ...invRes.data.items] : invRes.data.items,
          );
          setInvNextCursor(invRes.data.nextCursor);
        }
      } finally {
        if (cursor) setLoadingMoreInv(false);
      }
    },
    [],
  );

  const loadRecentSalesAndVariants = useCallback(async () => {
    if (!window.poshak) return;
    const [salesRes] = await Promise.all([
      window.poshak.sales.list({ limit: 15 }),
      loadReplacementInventory(replacementSearch, null),
    ]);
    if (salesRes.ok) {
      setRecentSales(salesRes.data.items);
    }
  }, [loadReplacementInventory, replacementSearch]);

  useEffect(() => {
    const t = setTimeout(() => {
      void loadRecentSalesAndVariants();
    }, 0);
    return () => clearTimeout(t);
  }, [loadRecentSalesAndVariants]);

  const loadSaleContext = async (query: { saleId?: string; invoiceNo?: string }) => {
    if (!window.poshak?.returns) return;
    setLookupLoading(true);
    setLookupError(null);
    setSubmitError(null);
    setCompletedReturn(null);
    setPrintStatus(null);
    setPrintError(null);

    try {
      const res = await window.poshak.returns.getSaleContext(query);
      if (!res.ok) {
        setLookupError(res.error.message);
        setSaleCtx(null);
        return;
      }
      setSaleCtx(res.data);
      const initSel: Record<string, ReturnSelectionState> = {};
      for (const item of res.data.items) {
        initSel[item.saleItemId] = { quantity: 0, condition: 'SALEABLE' };
      }
      setSelections(initSel);
      setReplacementLines([]);
      setReason('');
      setNotes('');
      setCashReceivedPkr('');
      setRefundSettlementMode(res.data.customer ? 'AUTO_CREDIT_THEN_CASH' : 'CASH_REFUND');
      setCustomerCreditPkr('');
      setPendingRequestId(crypto.randomUUID());
    } finally {
      setLookupLoading(false);
    }
  };

  const handleInvoiceSearch = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = invoiceSearch.trim().toUpperCase();
    if (!trimmed) {
      setLookupError('Enter an invoice number (e.g. POS-000001).');
      return;
    }
    setInvoiceSearch(trimmed);
    void loadSaleContext({ invoiceNo: trimmed });
  };

  const updateSelection = (saleItemId: string, patch: Partial<ReturnSelectionState>) => {
    setSelections((prev) => ({
      ...prev,
      [saleItemId]: {
        ...(prev[saleItemId] ?? { quantity: 0, condition: 'SALEABLE' }),
        ...patch,
      },
    }));
  };

  const handleAddReplacementByBarcode = async () => {
    const code = barcodeInput.trim();
    if (!code || !window.poshak?.sales) return;
    setExchangeLookupError(null);
    const res = await window.poshak.sales.lookupBarcode({ code });
    if (!res.ok) {
      setExchangeLookupError(res.error.message);
      return;
    }
    if (res.data.status !== 'FOUND_ACTIVE' || !res.data.variant) {
      setExchangeLookupError(`Barcode "${code}" is unavailable (${res.data.status}).`);
      return;
    }
    if (res.data.availableQty <= 0) {
      setExchangeLookupError(`${res.data.variant.sku} is out of stock.`);
      return;
    }
    const v = res.data.variant;
    addOrIncrementReplacement({
      variantId: v.id,
      sku: v.sku,
      label: `${v.designName} · ${v.sizeName}/${v.colorName}`,
      unitPricePaisa: BigInt(v.sellingPricePaisa),
      availableQty: res.data.availableQty,
    });
    setBarcodeInput('');
  };

  const handleAddSelectedVariant = () => {
    if (!selectedVariantId) return;
    const v = inventoryItems.find((item) => item.id === selectedVariantId);
    if (!v) return;
    if (v.availableQty <= 0) {
      setExchangeLookupError(`${v.sku} is currently out of stock.`);
      return;
    }
    setExchangeLookupError(null);
    addOrIncrementReplacement({
      variantId: v.id,
      sku: v.sku,
      label: `${v.designName} · ${v.sizeName}/${v.colorName}`,
      unitPricePaisa: BigInt(v.sellingPricePaisa),
      availableQty: v.availableQty,
    });
    setSelectedVariantId('');
  };

  const addOrIncrementReplacement = (entry: Omit<ReplacementDraftLine, 'quantity' | 'discountPkr'>) => {
    setReplacementLines((prev) => {
      const idx = prev.findIndex((l) => l.variantId === entry.variantId);
      if (idx >= 0) {
        const next = [...prev];
        next[idx] = { ...next[idx], quantity: next[idx].quantity + 1 };
        return next;
      }
      return [...prev, { ...entry, quantity: 1, discountPkr: '' }];
    });
  };

  const activeReturnItems = useMemo(() => {
    if (!saleCtx) return [];
    return saleCtx.items
      .map((item) => {
        const sel = selections[item.saleItemId];
        const qty = sel?.quantity ?? 0;
        const condition = sel?.condition ?? 'SALEABLE';
        const remQty = item.remainingReturnableQuantity;
        const remRefund = BigInt(item.remainingRefundablePaisa);
        const estRefund =
          qty <= 0 || remQty <= 0
            ? 0n
            : qty === remQty
              ? remRefund
              : (remRefund * BigInt(qty)) / BigInt(remQty);
        return { item, qty, condition, estRefund };
      })
      .filter((entry) => entry.qty > 0);
  }, [saleCtx, selections]);

  const totalReturnValuePaisa = useMemo(
    () => activeReturnItems.reduce((sum, entry) => sum + entry.estRefund, 0n),
    [activeReturnItems],
  );

  const replacementCalc = useMemo(() => {
    let totalPaisa = 0n;
    let invalidDiscount = false;
    for (const line of replacementLines) {
      const gross = BigInt(line.quantity) * line.unitPricePaisa;
      const disc = parsePkrToPaisaSafe(line.discountPkr);
      if (disc === null || disc > gross) {
        invalidDiscount = true;
      } else {
        totalPaisa += gross - disc;
      }
    }
    return { totalPaisa, invalidDiscount };
  }, [replacementLines]);

  const netDifferencePaisa =
    mode === 'EXCHANGE'
      ? replacementCalc.totalPaisa - totalReturnValuePaisa
      : -totalReturnValuePaisa;

  const cashReceivedPaisa = parsePkrToPaisaSafe(cashReceivedPkr);
  const changeReturnedPaisa =
    netDifferencePaisa > 0n && cashReceivedPaisa !== null && cashReceivedPaisa >= netDifferencePaisa
      ? cashReceivedPaisa - netDifferencePaisa
      : 0n;

  const validationError = useMemo(() => {
    if (!saleCtx) return 'Select an original sale invoice first.';
    if (activeReturnItems.length === 0) return 'Select at least one item quantity to return.';
    for (const entry of activeReturnItems) {
      if (entry.qty > entry.item.remainingReturnableQuantity) {
        return `Quantity for ${entry.item.skuSnapshot} exceeds remaining returnable quantity (${entry.item.remainingReturnableQuantity}).`;
      }
    }
    if (!reason.trim()) return 'Return/exchange reason is required.';
    if (mode === 'EXCHANGE') {
      if (replacementLines.length === 0) {
        return 'Add at least one replacement item for an exchange.';
      }
      for (const line of replacementLines) {
        if (line.quantity > line.availableQty) {
          return `Replacement quantity for ${line.sku} exceeds available stock (${line.availableQty}).`;
        }
      }
      if (replacementCalc.invalidDiscount) {
        return 'One or more replacement item discounts are invalid or exceed line total.';
      }
    }
    if (netDifferencePaisa > 0n) {
      if (cashReceivedPaisa === null || cashReceivedPaisa < netDifferencePaisa) {
        return `Additional cash received must be at least ${formatPaisa(netDifferencePaisa)}.`;
      }
    }
    return null;
  }, [
    saleCtx,
    activeReturnItems,
    reason,
    mode,
    replacementLines,
    replacementCalc.invalidDiscount,
    netDifferencePaisa,
    cashReceivedPaisa,
  ]);

  const handleSubmitConfirmed = async () => {
    if (!saleCtx || !window.poshak?.returns || validationError || submitting) return;
    setSubmitting(true);
    setSubmitError(null);
    const reqId = pendingRequestId ?? crypto.randomUUID();
    setPendingRequestId(reqId);

    try {
      const res = await window.poshak.returns.create({
        clientRequestId: reqId,
        originalSaleId: saleCtx.saleId,
        type: mode,
        reason: reason.trim(),
        notes: notes.trim() || null,
        cashReceivedPkr: netDifferencePaisa > 0n ? cashReceivedPkr.trim() : undefined,
        refundSettlementMode:
          netDifferencePaisa < 0n && saleCtx.customer ? refundSettlementMode : 'CASH_REFUND',
        customerCreditPkr:
          netDifferencePaisa < 0n && saleCtx.customer && refundSettlementMode === 'MIXED'
            ? customerCreditPkr.trim()
            : undefined,
        returnItems: activeReturnItems.map((entry) => ({
          originalSaleItemId: entry.item.saleItemId,
          quantity: entry.qty,
          condition: entry.condition,
        })),
        exchangeItems:
          mode === 'EXCHANGE'
            ? replacementLines.map((line) => ({
                variantId: line.variantId,
                quantity: line.quantity,
                discountPkr: line.discountPkr.trim() || undefined,
              }))
            : undefined,
      });

      if (!res.ok) {
        setSubmitError(res.error.message);
        setConfirmOpen(false);
        return;
      }

      setCompletedReturn(res.data.salesReturn);
      setConfirmOpen(false);
      setSaleCtx(null);
      setPendingRequestId(null);
      void loadRecentSalesAndVariants();
    } finally {
      setSubmitting(false);
    }
  };

  const handlePrintReceipt = async (paperWidthMm: 58 | 80) => {
    if (!completedReturn || !window.poshak?.returns) return;
    setPrinting(true);
    setPrintStatus(null);
    setPrintError(null);
    try {
      const res = await window.poshak.returns.printReceipt({
        salesReturnId: completedReturn.id,
        isReprint: false,
        paperWidthMm,
      });
      if (!res.ok) {
        setPrintError(res.error.message);
        return;
      }
      if (res.data.status === 'CANCELLED') {
        setPrintStatus('Print dialog was cancelled. The return/exchange remains saved.');
        return;
      }
      setPrintStatus(`Printed ${res.data.paperWidthMm}mm receipt for ${res.data.invoiceNo}.`);
    } finally {
      setPrinting(false);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      {completedReturn && (
        <Card
          title={`Completed ${completedReturn.type}: ${completedReturn.returnNo}`}
          subtitle={`Original Invoice: ${completedReturn.originalInvoiceNo} · Settlement: ${completedReturn.settlementType}`}
          actions={<Badge variant="success">COMMITTED</Badge>}
        >
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {printError && <div className="alert alert-error">{printError}</div>}
            {printStatus && <div className="alert alert-success">{printStatus}</div>}

            <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap', fontSize: 13 }}>
              <span>Return Value: <strong>{completedReturn.totalReturnValueDisplay}</strong></span>
              {completedReturn.type === 'EXCHANGE' && (
                <span>Replacement Value: <strong>{completedReturn.totalReplacementValueDisplay}</strong></span>
              )}
              {completedReturn.settlementType === 'CASH_REFUND' && (
                <span>Cash Refund: <strong>{completedReturn.cashRefundDisplay}</strong></span>
              )}
              {completedReturn.settlementType === 'CASH_ADDITIONAL_PAYMENT' && (
                <span>
                  Additional Paid: <strong>{completedReturn.netDifferenceDisplay}</strong> · Change:{' '}
                  <strong>{completedReturn.changeReturnedDisplay}</strong>
                </span>
              )}
            </div>

            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <button
                type="button"
                className="btn btn-primary"
                disabled={printing}
                onClick={() => void handlePrintReceipt(80)}
              >
                <Printer size={14} /> {printing ? 'Printing...' : 'Print Receipt (80mm)'}
              </button>
              <button
                type="button"
                className="btn"
                disabled={printing}
                onClick={() => void handlePrintReceipt(58)}
              >
                <Printer size={14} /> Print 58mm
              </button>
            </div>
          </div>
        </Card>
      )}

      <Card
        title="1. Find Original Sale"
        subtitle="Enter a POS invoice number or pick from recent completed sales"
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <form onSubmit={handleInvoiceSearch} style={{ display: 'flex', gap: 8 }}>
            <div style={{ position: 'relative', flex: 1 }}>
              <Search
                size={14}
                style={{ position: 'absolute', left: 10, top: 11, color: 'var(--text-muted)' }}
              />
              <input
                type="text"
                className="input"
                style={{ paddingLeft: 30, width: '100%' }}
                placeholder="Enter invoice number (e.g. POS-000001)..."
                value={invoiceSearch}
                onChange={(e) => setInvoiceSearch(e.target.value)}
              />
            </div>
            <button type="submit" className="btn btn-primary" disabled={lookupLoading}>
              {lookupLoading ? 'Loading...' : 'Load Sale'}
            </button>
          </form>

          {lookupError && <div className="alert alert-error">{lookupError}</div>}

          {recentSales.length > 0 && !saleCtx && (
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
              <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>Recent Sales:</span>
              {recentSales.slice(0, 6).map((s) => (
                <button
                  key={s.id}
                  type="button"
                  className="btn"
                  style={{ fontSize: 12, padding: '4px 10px' }}
                  onClick={() => {
                    setInvoiceSearch(s.invoiceNo);
                    void loadSaleContext({ saleId: s.id });
                  }}
                >
                  {s.invoiceNo} ({s.grandTotalDisplay})
                </button>
              ))}
            </div>
          )}
        </div>
      </Card>

      {saleCtx && (
        <>
          <Card
            title={`2. Select Returned Items — ${saleCtx.invoiceNo}`}
            subtitle={`Sold ${new Date(saleCtx.soldAt).toLocaleString()} · Grand Total: ${saleCtx.grandTotalDisplay}`}
            actions={
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="btn"
                  onClick={() => {
                    setSaleCtx(null);
                    setSubmitError(null);
                  }}
                >
                  Change Sale
                </button>
                <button
                  type="button"
                  className={`btn ${mode === 'RETURN' ? 'btn-primary' : ''}`}
                  onClick={() => setMode('RETURN')}
                >
                  <RotateCcw size={14} /> Pure Return
                </button>
                <button
                  type="button"
                  className={`btn ${mode === 'EXCHANGE' ? 'btn-primary' : ''}`}
                  onClick={() => setMode('EXCHANGE')}
                >
                  Exchange
                </button>
              </div>
            }
          >
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {saleCtx.items.every((i) => i.remainingReturnableQuantity <= 0) && (
                <div className="alert alert-error">
                  All items on {saleCtx.invoiceNo} have already been returned.
                </div>
              )}
              {saleCtx.priorReturns.length > 0 && (
                <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                  Prior returns on this invoice:{' '}
                  {saleCtx.priorReturns.map((pr) => `${pr.returnNo} (${pr.type})`).join(', ')}
                </div>
              )}
              {saleCtx.items.map((item) => {
                const sel = selections[item.saleItemId] ?? { quantity: 0, condition: 'SALEABLE' };
                const disabled = item.remainingReturnableQuantity <= 0;
                return (
                  <div
                    key={item.saleItemId}
                    style={{
                      border: '1px solid var(--border)',
                      borderRadius: 6,
                      padding: 10,
                      display: 'grid',
                      gridTemplateColumns: '1fr auto auto',
                      gap: 12,
                      alignItems: 'center',
                      opacity: disabled ? 0.6 : 1,
                    }}
                  >
                    <div>
                      <div style={{ fontWeight: 600, fontSize: 13 }}>
                        {item.productNameSnapshot} · {item.sizeSnapshot}/{item.colorSnapshot}
                      </div>
                      <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                        {item.skuSnapshot} · Sold: {item.soldQuantity} · Already Returned:{' '}
                        {item.alreadyReturnedQuantity} · Remaining:{' '}
                        <strong>{item.remainingReturnableQuantity}</strong> · Net:{' '}
                        {item.finalLineNetDisplay}
                      </div>
                    </div>

                    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      <label style={{ fontSize: 11 }}>Return Qty</label>
                      <input
                        type="number"
                        className="input"
                        style={{ width: 70 }}
                        min={0}
                        max={item.remainingReturnableQuantity}
                        disabled={disabled}
                        value={sel.quantity}
                        onChange={(e) => {
                          const raw = Number.parseInt(e.target.value, 10);
                          const clamped = Number.isNaN(raw)
                            ? 0
                            : Math.max(0, Math.min(item.remainingReturnableQuantity, raw));
                          updateSelection(item.saleItemId, { quantity: clamped });
                        }}
                      />
                    </div>

                    <select
                      className="input"
                      disabled={disabled || sel.quantity <= 0}
                      value={sel.condition}
                      onChange={(e) =>
                        updateSelection(item.saleItemId, {
                          condition: e.target.value as ReturnCondition,
                        })
                      }
                    >
                      <option value="SALEABLE">SALEABLE (Restock)</option>
                      <option value="DAMAGED">DAMAGED (Quarantine)</option>
                      <option value="DEFECTIVE">DEFECTIVE (Quarantine)</option>
                    </select>
                  </div>
                );
              })}
            </div>
          </Card>

          {mode === 'EXCHANGE' && (
            <Card
              title="3. Replacement Items"
              subtitle="Scan a barcode or select an active variant for exchange"
            >
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  <input
                    type="text"
                    className="input"
                    style={{ flex: 1, minWidth: 180 }}
                    placeholder="Scan or enter replacement barcode..."
                    value={barcodeInput}
                    onChange={(e) => setBarcodeInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        void handleAddReplacementByBarcode();
                      }
                    }}
                  />
                  <button
                    type="button"
                    className="btn"
                    onClick={() => void handleAddReplacementByBarcode()}
                  >
                    <Plus size={14} /> Add by Barcode
                  </button>
                </div>

                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  <div style={{ position: 'relative', flex: 1, minWidth: 200 }}>
                    <Search
                      size={14}
                      style={{
                        position: 'absolute',
                        left: 10,
                        top: '50%',
                        transform: 'translateY(-50%)',
                        color: 'var(--text-muted)',
                      }}
                    />
                    <input
                      type="text"
                      className="input"
                      style={{ paddingLeft: 30 }}
                      placeholder="Search replacement suit by design name or SKU (all stock)..."
                      value={replacementSearch}
                      onChange={(e) => setReplacementSearch(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          void loadReplacementInventory(replacementSearch, null);
                        }
                      }}
                    />
                  </div>
                  <button
                    type="button"
                    className="btn"
                    onClick={() => void loadReplacementInventory(replacementSearch, null)}
                  >
                    <Search size={14} /> Search
                  </button>
                </div>

                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  <select
                    className="input"
                    style={{ flex: 1, minWidth: 220 }}
                    value={selectedVariantId}
                    onChange={(e) => setSelectedVariantId(e.target.value)}
                  >
                    <option value="">
                      -- Select in-stock variant ({inventoryItems.length} loaded) --
                    </option>
                    {inventoryItems.map((v) => (
                      <option key={v.id} value={v.id} disabled={v.availableQty <= 0}>
                        {v.sku} · {v.designName} ({v.sizeName}/{v.colorName}) — {v.sellingPricePkr} (Avail: {v.availableQty})
                      </option>
                    ))}
                  </select>
                  {invNextCursor && (
                    <button
                      type="button"
                      className="btn"
                      disabled={loadingMoreInv}
                      onClick={() => void loadReplacementInventory(replacementSearch, invNextCursor)}
                    >
                      {loadingMoreInv ? 'Loading...' : 'Load More (+100)'}
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn"
                    disabled={!selectedVariantId}
                    onClick={handleAddSelectedVariant}
                  >
                    <Plus size={14} /> Add Variant
                  </button>
                </div>

                {exchangeLookupError && <div className="alert alert-error">{exchangeLookupError}</div>}

                {replacementLines.map((line) => (
                  <div
                    key={line.variantId}
                    style={{
                      border: '1px solid var(--border)',
                      borderRadius: 6,
                      padding: 10,
                      display: 'grid',
                      gridTemplateColumns: '1fr auto auto auto',
                      gap: 10,
                      alignItems: 'center',
                    }}
                  >
                    <div>
                      <div style={{ fontWeight: 600, fontSize: 13 }}>{line.label}</div>
                      <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                        {line.sku} · Price: {formatPaisa(line.unitPricePaisa)}
                      </div>
                    </div>

                    <input
                      type="number"
                      className="input"
                      style={{ width: 70 }}
                      min={1}
                      max={line.availableQty}
                      value={line.quantity}
                      onChange={(e) => {
                        const qty = Math.max(1, Number.parseInt(e.target.value, 10) || 1);
                        setReplacementLines((prev) =>
                          prev.map((l) =>
                            l.variantId === line.variantId ? { ...l, quantity: qty } : l,
                          ),
                        );
                      }}
                    />

                    <input
                      type="text"
                      className="input"
                      style={{ width: 110 }}
                      placeholder="Disc (PKR)"
                      value={line.discountPkr}
                      onChange={(e) => {
                        const val = e.target.value;
                        setReplacementLines((prev) =>
                          prev.map((l) =>
                            l.variantId === line.variantId ? { ...l, discountPkr: val } : l,
                          ),
                        );
                      }}
                    />

                    <button
                      type="button"
                      className="btn"
                      onClick={() =>
                        setReplacementLines((prev) =>
                          prev.filter((l) => l.variantId !== line.variantId),
                        )
                      }
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                ))}
              </div>
            </Card>
          )}

          <Card title="Settlement & Reason">
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                <div>
                  <label style={{ fontSize: 12, fontWeight: 600 }}>Reason (Required)</label>
                  <input
                    type="text"
                    className="input"
                    style={{ width: '100%', marginTop: 4 }}
                    placeholder="e.g., Size mismatch, stitching defect..."
                    value={reason}
                    onChange={(e) => setReason(e.target.value)}
                  />
                </div>
                <div>
                  <label style={{ fontSize: 12, fontWeight: 600 }}>Notes (Optional)</label>
                  <input
                    type="text"
                    className="input"
                    style={{ width: '100%', marginTop: 4 }}
                    placeholder="Optional internal note..."
                    value={notes}
                    onChange={(e) => setNotes(e.target.value)}
                  />
                </div>
              </div>

              <div
                style={{
                  border: '1px solid var(--border)',
                  borderRadius: 6,
                  padding: 12,
                  background: 'var(--bg-subtle)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 6,
                  fontSize: 13,
                }}
              >
                <div>Return Value: <strong>{formatPaisa(totalReturnValuePaisa)}</strong></div>
                {mode === 'EXCHANGE' && (
                  <div>Replacement Value: <strong>{formatPaisa(replacementCalc.totalPaisa)}</strong></div>
                )}
                {netDifferencePaisa < 0n && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    <div>
                      Total Refund / Credit Value:{' '}
                      <strong>{formatPaisa(-netDifferencePaisa)}</strong>
                    </div>
                    {saleCtx.customer && (
                      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                        <span style={{ fontSize: 12 }}>
                          Customer: <strong>{saleCtx.customer.customerName}</strong> (Outstanding:{' '}
                          <strong>{saleCtx.customer.totalInvoiceDueDisplay}</strong>)
                        </span>
                        <select
                          className="input"
                          value={refundSettlementMode}
                          onChange={(e) =>
                            setRefundSettlementMode(e.target.value as RefundSettlementMode)
                          }
                        >
                          <option value="AUTO_CREDIT_THEN_CASH">
                            Auto: Credit Udhaar First, Refund Remainder Cash
                          </option>
                          <option value="CUSTOMER_CREDIT">100% Customer Account Credit</option>
                          <option value="MIXED">Mixed (Custom Credit + Cash Refund)</option>
                          <option value="CASH_REFUND">100% Cash Refund</option>
                        </select>
                        {refundSettlementMode === 'MIXED' && (
                          <input
                            type="text"
                            className="input"
                            style={{ width: 170 }}
                            placeholder="Account Credit (PKR)"
                            value={customerCreditPkr}
                            onChange={(e) => setCustomerCreditPkr(e.target.value)}
                          />
                        )}
                      </div>
                    )}
                  </div>
                )}
                {netDifferencePaisa > 0n && (
                  <div style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
                    <span>
                      Additional Payment Due: <strong>{formatPaisa(netDifferencePaisa)}</strong>
                    </span>
                    <input
                      type="text"
                      className="input"
                      style={{ width: 150 }}
                      placeholder="Cash Received (PKR)"
                      value={cashReceivedPkr}
                      onChange={(e) => setCashReceivedPkr(e.target.value)}
                    />
                    <span>Change: <strong>{formatPaisa(changeReturnedPaisa)}</strong></span>
                  </div>
                )}
                {netDifferencePaisa === 0n && (
                  <div>
                    Settlement:{' '}
                    <strong>{mode === 'EXCHANGE' ? 'EVEN EXCHANGE (Rs 0)' : 'NO CASH MOVEMENT'}</strong>
                  </div>
                )}
              </div>

              {submitError && <div className="alert alert-error">{submitError}</div>}

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={Boolean(validationError) || submitting}
                  onClick={() => setConfirmOpen(true)}
                >
                  {submitting
                    ? 'Processing...'
                    : mode === 'EXCHANGE'
                      ? 'Review & Confirm Exchange'
                      : 'Review & Confirm Return'}
                </button>
              </div>
              {validationError && (
                <div style={{ fontSize: 12, color: 'var(--text-muted)', textAlign: 'right' }}>
                  {validationError}
                </div>
              )}
            </div>
          </Card>

          <ConfirmDialog
            open={confirmOpen}
            title={`Confirm ${mode === 'EXCHANGE' ? 'Sales Exchange' : 'Sales Return'}`}
            message={`Return ${activeReturnItems.reduce((s, e) => s + e.qty, 0)} unit(s) worth ${formatPaisa(totalReturnValuePaisa)} from ${saleCtx.invoiceNo}. ${
              netDifferencePaisa < 0n
                ? `Cash refund: ${formatPaisa(-netDifferencePaisa)}.`
                : netDifferencePaisa > 0n
                  ? `Additional cash due: ${formatPaisa(netDifferencePaisa)} (Change: ${formatPaisa(changeReturnedPaisa)}).`
                  : mode === 'EXCHANGE'
                    ? 'Even exchange (Rs 0).'
                    : 'No cash movement (Rs 0).'
            }`}
            confirmLabel={submitting ? 'Submitting...' : 'Confirm & Commit'}
            busy={submitting}
            onCancel={() => setConfirmOpen(false)}
            onConfirm={() => void handleSubmitConfirmed()}
          />
        </>
      )}
    </div>
  );
}
