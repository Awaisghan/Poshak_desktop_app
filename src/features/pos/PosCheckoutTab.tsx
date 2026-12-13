import { useCallback, useEffect, useMemo, useState } from 'react';
import { Minus, Plus, Printer, ScanBarcode, Search, ShoppingBag, Trash2 } from 'lucide-react';
import { Badge } from '../../components/ui/Badge';
import { Card } from '../../components/ui/Card';
import { CurrencyInput } from '../../components/ui/CurrencyInput';
import { useBarcodeScanner } from '../../hooks/useBarcodeScanner';
import { formatPaisaToDisplay, tryParsePkrToPaisa, validatePkrInput } from '../../utils/currencyInput';
import type { CustomerDetail, CustomerItem, InventoryItem, SaleRecord } from '../../types/ipc';

interface CartItem {
  variantId: string;
  sku: string;
  designName: string;
  designCode: string;
  sizeName: string;
  colorName: string;
  unitPricePaisa: bigint;
  unitPriceDisplay: string;
  soldPricePkr: string;
  availableQty: number;
  quantity: number;
  discountPkr: string;
}

function paisaToEditablePkr(paisa: bigint): string {
  const whole = paisa / 100n;
  const frac = paisa % 100n;
  return frac === 0n ? whole.toString() : `${whole.toString()}.${frac.toString().padStart(2, '0')}`;
}

function makeClientRequestId(): string {
  return `pos-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export function PosCheckoutTab() {
  const [search, setSearch] = useState('');
  const [catalogItems, setCatalogItems] = useState<InventoryItem[]>([]);
  const [loadingCatalog, setLoadingCatalog] = useState(true);

  const [manualBarcode, setManualBarcode] = useState('');
  const [cart, setCart] = useState<CartItem[]>([]);
  const [invoiceDiscountPkr, setInvoiceDiscountPkr] = useState('');
  const [amountReceivedPkr, setAmountReceivedPkr] = useState('');
  const [notes, setNotes] = useState('');
  const [clientRequestId, setClientRequestId] = useState(() => makeClientRequestId());

  const [checkingOut, setCheckingOut] = useState(false);
  const [allowPriceOverride, setAllowPriceOverride] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [lastSale, setLastSale] = useState<SaleRecord | null>(null);
  const [printMessage, setPrintMessage] = useState<string | null>(null);
  const [printingReceipt, setPrintingReceipt] = useState(false);

  // Customer / Udhaar checkout state
  const [customers, setCustomers] = useState<CustomerItem[]>([]);
  const [selectedCustomerId, setSelectedCustomerId] = useState<string>('');
  const [selectedCustomerDetail, setSelectedCustomerDetail] = useState<CustomerDetail | null>(null);
  const [isCreditSale, setIsCreditSale] = useState(false);
  const [advanceAppliedPkr, setAdvanceAppliedPkr] = useState('');
  const [overrideCreditLimit, setOverrideCreditLimit] = useState(false);
  const [creditLimitOverrideReason, setCreditLimitOverrideReason] = useState('');

  const loadCatalog = useCallback(async (searchTerm = '') => {
    if (!window.poshak) return;
    setLoadingCatalog(true);
    try {
      const res = await window.poshak.inventory.list({
        limit: 20,
        search: searchTerm.trim() || undefined,
        stockFilter: 'in_stock',
      });
      if (res.ok) {
        setCatalogItems(res.data.items);
      }
    } finally {
      setLoadingCatalog(false);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    window.poshak?.inventory
      .list({ limit: 20, stockFilter: 'in_stock' })
      .then((res) => {
        if (cancelled) return;
        setLoadingCatalog(false);
        if (res.ok) {
          setCatalogItems(res.data.items);
        }
      });
    window.poshak?.customers
      ?.list({ limit: 100, includeInactive: false })
      .then((res) => {
        if (!cancelled && res.ok) {
          setCustomers(res.data.items);
        }
      });
    window.poshak?.settings?.list().then((res) => {
      if (!cancelled && res.ok) {
        const setting = res.data.find((s) => s.key === 'pos.allowPriceOverride');
        if (setting) {
          setAllowPriceOverride(setting.value !== 'false');
        }
      }
    });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    if (!selectedCustomerId || !window.poshak?.customers) {
      Promise.resolve().then(() => {
        if (!cancelled) {
          setSelectedCustomerDetail(null);
          setIsCreditSale(false);
          setAdvanceAppliedPkr('');
          setOverrideCreditLimit(false);
          setCreditLimitOverrideReason('');
        }
      });
      return () => {
        cancelled = true;
      };
    }
    window.poshak.customers.get({ id: selectedCustomerId }).then((res) => {
      if (!cancelled && res.ok) {
        setSelectedCustomerDetail(res.data);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [selectedCustomerId]);

  const addVariantToCart = useCallback(
    (entry: {
      variantId: string;
      sku: string;
      designName: string;
      designCode: string;
      sizeName: string;
      colorName: string;
      unitPricePaisa: bigint;
      unitPriceDisplay: string;
      availableQty: number;
    }) => {
      setError(null);
      setLastSale(null);
      setPrintMessage(null);

      if (entry.availableQty <= 0) {
        setError(`"${entry.sku}" is currently out of stock.`);
        return;
      }

      setCart((prev) => {
        const existing = prev.find((c) => c.variantId === entry.variantId);
        if (existing) {
          if (existing.quantity + 1 > entry.availableQty) {
            setError(`Only ${entry.availableQty} unit(s) of "${entry.sku}" available in stock.`);
            return prev;
          }
          return prev.map((c) =>
            c.variantId === entry.variantId
              ? { ...c, quantity: c.quantity + 1, availableQty: entry.availableQty }
              : c,
          );
        }
        return [
          ...prev,
          {
            ...entry,
            soldPricePkr: paisaToEditablePkr(entry.unitPricePaisa),
            quantity: 1,
            discountPkr: '',
          },
        ];
      });
      setClientRequestId(makeClientRequestId());
    },
    [],
  );

  const handleBarcodeScan = useCallback(
    async (rawCode: string) => {
      const code = rawCode.trim();
      if (!code || !window.poshak) return;
      setError(null);
      const res = await window.poshak.sales.lookupBarcode({ code });
      if (!res.ok) {
        setError(res.error.message);
        return;
      }
      if (res.data.status !== 'FOUND_ACTIVE' || !res.data.variant) {
        const msg =
          res.data.status === 'UNKNOWN_BARCODE'
            ? `Unknown barcode "${code}". Cannot add to cart.`
            : res.data.status === 'BARCODE_DEACTIVATED'
              ? `Barcode "${code}" is deactivated${res.data.barcode?.replacedByCode ? ` (replaced by ${res.data.barcode.replacedByCode})` : ''}.`
              : `Variant for barcode "${code}" is archived.`;
        setError(msg);
        return;
      }

      const v = res.data.variant;
      addVariantToCart({
        variantId: v.id,
        sku: v.sku,
        designName: v.designName,
        designCode: v.designCode,
        sizeName: v.sizeName,
        colorName: v.colorName,
        unitPricePaisa: BigInt(v.sellingPricePaisa),
        unitPriceDisplay: v.sellingPriceDisplay,
        availableQty: res.data.availableQty,
      });
      setManualBarcode('');
    },
    [addVariantToCart],
  );

  // Safe global USB HID scanner listener (automatically ignores inputs/modals)
  useBarcodeScanner({
    enabled: !checkingOut,
    onScan: (code) => {
      void handleBarcodeScan(code);
    },
  });

  const totals = useMemo(() => {
    let subtotal = 0n;
    let itemDiscounts = 0n;
    for (const c of cart) {
      const effectivePrice = allowPriceOverride
        ? (tryParsePkrToPaisa(c.soldPricePkr) ?? c.unitPricePaisa)
        : c.unitPricePaisa;
      const gross = BigInt(c.quantity) * effectivePrice;
      const disc = tryParsePkrToPaisa(c.discountPkr) ?? 0n;
      subtotal += gross > disc ? gross - disc : 0n;
      itemDiscounts += disc;
    }
    const invDisc = tryParsePkrToPaisa(invoiceDiscountPkr) ?? 0n;
    const grandTotal = subtotal > invDisc ? subtotal - invDisc : 0n;
    const advApplied = selectedCustomerId ? (tryParsePkrToPaisa(advanceAppliedPkr) ?? 0n) : 0n;
    const payableAfterAdvance = grandTotal > advApplied ? grandTotal - advApplied : 0n;
    const received = tryParsePkrToPaisa(amountReceivedPkr);
    const change =
      received !== null && received >= payableAfterAdvance ? received - payableAfterAdvance : null;
    const creditDue =
      isCreditSale && received !== null && received < payableAfterAdvance
        ? payableAfterAdvance - received
        : 0n;
    return {
      subtotal,
      itemDiscounts,
      invDisc,
      grandTotal,
      advApplied,
      payableAfterAdvance,
      received,
      change,
      creditDue,
    };
  }, [cart, allowPriceOverride, invoiceDiscountPkr, amountReceivedPkr, selectedCustomerId, advanceAppliedPkr, isCreditSale]);

  const printReceiptForSale = async (saleId: string, isReprint = false) => {
    if (!window.poshak) return;
    setPrintingReceipt(true);
    setPrintMessage(null);
    try {
      const res = await window.poshak.sales.printReceipt({ saleId, isReprint });
      if (!res.ok) {
        setPrintMessage(`Sale saved, but receipt print failed: ${res.error.message}`);
        return;
      }
      if (res.data.status === 'CANCELLED') {
        setPrintMessage('Sale saved. Receipt print dialog was cancelled.');
        return;
      }
      setPrintMessage(`Receipt printed for ${res.data.invoiceNo} (${res.data.paperWidthMm}mm).`);
    } finally {
      setPrintingReceipt(false);
    }
  };

  const handleCheckout = async (andPrint: boolean) => {
    if (!window.poshak || checkingOut) return;
    setError(null);
    setPrintMessage(null);

    if (cart.length === 0) {
      setError('Add at least one item to the cart.');
      return;
    }

    for (const c of cart) {
      if (allowPriceOverride) {
        const pCheck = validatePkrInput(c.soldPricePkr, { required: true });
        if (!pCheck.valid || (tryParsePkrToPaisa(c.soldPricePkr) ?? 0n) <= 0n) {
          setError(`Item "${c.sku}" selling price must be greater than Rs. 0.`);
          return;
        }
      }
      const dCheck = validatePkrInput(c.discountPkr, { required: false });
      if (!dCheck.valid) {
        setError(`Item "${c.sku}" discount: ${dCheck.error}`);
        return;
      }
    }

    const invDiscCheck = validatePkrInput(invoiceDiscountPkr, { required: false });
    if (!invDiscCheck.valid) {
      setError(`Invoice discount: ${invDiscCheck.error}`);
      return;
    }

    const cashInputRaw = isCreditSale && amountReceivedPkr.trim() === '' ? '0' : amountReceivedPkr;
    const cashCheck = validatePkrInput(cashInputRaw, { required: true });
    if (!cashCheck.valid) {
      setError(`Cash received: ${cashCheck.error}`);
      return;
    }

    const receivedForCheck = tryParsePkrToPaisa(cashInputRaw) ?? 0n;
    if (!isCreditSale && receivedForCheck < totals.payableAfterAdvance) {
      setError(
        `Cash received must be at least ${formatPaisaToDisplay(totals.payableAfterAdvance)}.`,
      );
      return;
    }

    const advCheck = validatePkrInput(advanceAppliedPkr, { required: false });
    if (!advCheck.valid) {
      setError(`Advance applied: ${advCheck.error}`);
      return;
    }

    setCheckingOut(true);
    try {
      const res = await window.poshak.sales.create({
        clientRequestId,
        customerId: selectedCustomerId || null,
        isCreditSale: Boolean(selectedCustomerId && isCreditSale),
        advanceAppliedPkr: selectedCustomerId ? (advCheck.normalizedForIpc ?? undefined) : undefined,
        overrideCreditLimit: overrideCreditLimit || undefined,
        creditLimitOverrideReason: overrideCreditLimit ? creditLimitOverrideReason.trim() : undefined,
        invoiceDiscountPkr: invDiscCheck.normalizedForIpc ?? undefined,
        amountReceivedPkr: cashCheck.normalizedForIpc!,
        notes: notes.trim() || null,
        items: cart.map((c) => {
          const parsedSold = allowPriceOverride ? tryParsePkrToPaisa(c.soldPricePkr) : null;
          const isOverridden =
            allowPriceOverride && parsedSold !== null && parsedSold !== c.unitPricePaisa;
          return {
            variantId: c.variantId,
            quantity: c.quantity,
            discountPkr: validatePkrInput(c.discountPkr, { required: false }).normalizedForIpc ?? undefined,
            unitPriceOverridePkr: isOverridden
              ? (validatePkrInput(c.soldPricePkr, { required: true }).normalizedForIpc ?? undefined)
              : undefined,
          };
        }),
      });

      if (!res.ok) {
        setError(res.error.message);
        return;
      }

      const completedSale = res.data.sale;
      setLastSale(completedSale);
      setCart([]);
      setInvoiceDiscountPkr('');
      setAmountReceivedPkr('');
      setAdvanceAppliedPkr('');
      setIsCreditSale(false);
      setOverrideCreditLimit(false);
      setCreditLimitOverrideReason('');
      setNotes('');
      setClientRequestId(makeClientRequestId());
      if (selectedCustomerId && window.poshak?.customers) {
        const custRefresh = await window.poshak.customers.get({ id: selectedCustomerId });
        if (custRefresh.ok) setSelectedCustomerDetail(custRefresh.data);
      }
      await loadCatalog(search);

      if (andPrint) {
        await printReceiptForSale(completedSale.id, false);
      }
    } finally {
      setCheckingOut(false);
    }
  };

  return (
    <div style={{ display: 'grid', gridTemplateColumns: '1.15fr 1fr', gap: 16, alignItems: 'start' }}>
      {/* Left Pane: Barcode Scan + In-Stock Variant Search */}
      <Card
        title="Scan or Select Suits"
        subtitle="USB barcode scanner works globally; or enter a barcode / search below."
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void handleBarcodeScan(manualBarcode);
            }}
            style={{ display: 'flex', gap: 8 }}
          >
            <input
              className="input"
              placeholder="Scan or type barcode (e.g. PSK000000001)..."
              value={manualBarcode}
              onChange={(e) => setManualBarcode(e.target.value)}
            />
            <button type="submit" className="btn btn-primary" disabled={!manualBarcode.trim()}>
              <ScanBarcode size={15} />
              Add
            </button>
          </form>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              void loadCatalog(search);
            }}
            style={{ display: 'flex', gap: 8 }}
          >
            <div style={{ position: 'relative', flex: 1 }}>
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
                className="input"
                style={{ paddingLeft: 30 }}
                placeholder="Search in-stock suits by name, SKU, or design code..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </div>
            <button type="submit" className="btn">
              Search
            </button>
          </form>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 8, maxHeight: 420, overflowY: 'auto' }}>
            {loadingCatalog ? (
              <div style={{ fontSize: 13, color: 'var(--text-muted)' }}>Loading available suits...</div>
            ) : catalogItems.length === 0 ? (
              <div style={{ fontSize: 13, color: 'var(--text-muted)' }}>No in-stock suits match your search.</div>
            ) : (
              catalogItems.map((item) => (
                <div
                  key={item.id}
                  style={{
                    border: '1px solid var(--border)',
                    borderRadius: 8,
                    padding: '8px 12px',
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    gap: 10,
                  }}
                >
                  <div>
                    <div style={{ fontWeight: 600, fontSize: 13 }}>
                      {item.designName} ({item.designCode})
                    </div>
                    <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                      {item.sizeName} / {item.colorName} · <code>{item.sku}</code>
                    </div>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                    <div style={{ textAlign: 'right' }}>
                      <div style={{ fontWeight: 700, fontSize: 13 }}>{item.sellingPricePkr}</div>
                      <Badge variant={item.isLowStock ? 'warning' : 'success'}>
                        {item.availableQty} in stock
                      </Badge>
                    </div>
                    <button
                      type="button"
                      className="btn"
                      onClick={() =>
                        addVariantToCart({
                          variantId: item.id,
                          sku: item.sku,
                          designName: item.designName,
                          designCode: item.designCode,
                          sizeName: item.sizeName,
                          colorName: item.colorName,
                          unitPricePaisa: BigInt(item.sellingPricePaisa),
                          unitPriceDisplay: item.sellingPricePkr,
                          availableQty: item.availableQty,
                        })
                      }
                    >
                      <Plus size={14} />
                      Add
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      </Card>

      {/* Right Pane: Cart & Cash Checkout */}
      <Card
        title="Current Sale Cart"
        subtitle="Cash payment checkout with automatic FIFO stock deduction."
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          {error && <div className="alert alert-error">{error}</div>}

          {lastSale && (
            <div className="alert alert-success" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div>
                <strong>Sale Completed: {lastSale.invoiceNo}</strong> · Total {lastSale.grandTotalDisplay} · Change{' '}
                <strong>{lastSale.payments[0]?.changeReturnedDisplay ?? 'PKR 0'}</strong>
              </div>
              {printMessage && <div style={{ fontSize: 12 }}>{printMessage}</div>}
              <div style={{ display: 'flex', gap: 8 }}>
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={printingReceipt}
                  onClick={() => void printReceiptForSale(lastSale.id, true)}
                >
                  <Printer size={14} />
                  {printingReceipt ? 'Printing...' : 'Print / Reprint Receipt'}
                </button>
              </div>
            </div>
          )}

          {cart.length === 0 ? (
            <div style={{ padding: '18px 0', textAlign: 'center', color: 'var(--text-muted)', fontSize: 13 }}>
              Cart is empty. Scan a barcode or click Add on a suit.
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8, maxHeight: 260, overflowY: 'auto' }}>
              {cart.map((c) => {
                const effectivePrice = allowPriceOverride
                  ? (tryParsePkrToPaisa(c.soldPricePkr) ?? c.unitPricePaisa)
                  : c.unitPricePaisa;
                const priceChanged = allowPriceOverride && effectivePrice !== c.unitPricePaisa;
                const discPaisa = tryParsePkrToPaisa(c.discountPkr) ?? 0n;
                const lineNet = BigInt(c.quantity) * effectivePrice - discPaisa;
                return (
                  <div
                    key={c.variantId}
                    style={{
                      border: '1px solid var(--border)',
                      borderRadius: 6,
                      padding: 8,
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 6,
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                      <div>
                        <strong style={{ fontSize: 13 }}>{c.designName}</strong>{' '}
                        <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                          ({c.sizeName}/{c.colorName})
                        </span>
                        <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                          {c.sku} · Tag {c.unitPriceDisplay} · Max {c.availableQty}
                          {priceChanged && (
                            <span style={{ color: '#b45309', fontWeight: 600 }}> · Custom Price</span>
                          )}
                        </div>
                      </div>
                      <strong>{formatPaisaToDisplay(lineNet)}</strong>
                    </div>

                    <div style={{ display: 'flex', gap: 8, alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                        <button
                          type="button"
                          className="btn"
                          style={{ padding: '2px 6px' }}
                          onClick={() => {
                            setClientRequestId(makeClientRequestId());
                            setCart((prev) =>
                              prev
                                .map((item) =>
                                  item.variantId === c.variantId
                                    ? { ...item, quantity: item.quantity - 1 }
                                    : item,
                                )
                                .filter((item) => item.quantity > 0),
                            );
                          }}
                        >
                          <Minus size={12} />
                        </button>
                        <span style={{ minWidth: 24, textAlign: 'center', fontWeight: 600 }}>{c.quantity}</span>
                        <button
                          type="button"
                          className="btn"
                          style={{ padding: '2px 6px' }}
                          disabled={c.quantity >= c.availableQty}
                          onClick={() => {
                            setClientRequestId(makeClientRequestId());
                            setCart((prev) =>
                              prev.map((item) =>
                                item.variantId === c.variantId
                                  ? { ...item, quantity: Math.min(item.availableQty, item.quantity + 1) }
                                  : item,
                              ),
                            );
                          }}
                        >
                          <Plus size={12} />
                        </button>
                      </div>

                      {allowPriceOverride && (
                        <div style={{ width: 128 }}>
                          <CurrencyInput
                            label="Sold Price"
                            value={c.soldPricePkr}
                            required
                            onChange={(val) => {
                              setClientRequestId(makeClientRequestId());
                              setCart((prev) =>
                                prev.map((item) =>
                                  item.variantId === c.variantId ? { ...item, soldPricePkr: val } : item,
                                ),
                              );
                            }}
                          />
                        </div>
                      )}

                      <div style={{ width: 118 }}>
                        <CurrencyInput
                          label="Item Disc"
                          value={c.discountPkr}
                          required={false}
                          onChange={(val) => {
                            setClientRequestId(makeClientRequestId());
                            setCart((prev) =>
                              prev.map((item) =>
                                item.variantId === c.variantId ? { ...item, discountPkr: val } : item,
                              ),
                            );
                          }}
                        />
                      </div>

                      <button
                        type="button"
                        className="btn"
                        style={{ padding: '4px 6px' }}
                        onClick={() => {
                          setClientRequestId(makeClientRequestId());
                          setCart((prev) => prev.filter((item) => item.variantId !== c.variantId));
                        }}
                      >
                        <Trash2 size={13} />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          <div style={{ border: '1px solid var(--border)', borderRadius: 8, padding: 10, display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div style={{ fontSize: 12, fontWeight: 600 }}>Customer Account (Optional)</div>
            <select
              className="input"
              value={selectedCustomerId}
              onChange={(e) => {
                setClientRequestId(makeClientRequestId());
                setSelectedCustomerId(e.target.value);
              }}
            >
              <option value="">Walk-in Customer (Cash Sale)</option>
              {customers.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.customerCode} · {c.name} {c.phone ? `(${c.phone})` : ''}
                </option>
              ))}
            </select>

            {selectedCustomerDetail && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 12 }}>
                <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', color: 'var(--text-secondary)' }}>
                  <span>Outstanding: <strong>{selectedCustomerDetail.totalInvoiceDueDisplay}</strong></span>
                  <span>Advance: <strong>{selectedCustomerDetail.paymentAdvanceAvailableDisplay}</strong></span>
                  {selectedCustomerDetail.creditLimitDisplay && (
                    <span>Limit: <strong>{selectedCustomerDetail.creditLimitDisplay}</strong></span>
                  )}
                </div>

                <div style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
                  <label style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                    <input
                      type="checkbox"
                      checked={isCreditSale}
                      onChange={(e) => {
                        setClientRequestId(makeClientRequestId());
                        setIsCreditSale(e.target.checked);
                      }}
                    />
                    Allow Credit / Udhaar Sale
                  </label>

                  {BigInt(selectedCustomerDetail.paymentAdvanceAvailablePaisa) > 0n && (
                    <div style={{ width: 170 }}>
                      <CurrencyInput
                        label="Apply Advance (PKR)"
                        value={advanceAppliedPkr}
                        required={false}
                        onChange={(val) => {
                          setClientRequestId(makeClientRequestId());
                          setAdvanceAppliedPkr(val);
                        }}
                      />
                    </div>
                  )}
                </div>

                {selectedCustomerDetail.creditLimitPaisa !== null &&
                  totals.creditDue > 0n &&
                  BigInt(selectedCustomerDetail.totalInvoiceDuePaisa) + totals.creditDue >
                    BigInt(selectedCustomerDetail.creditLimitPaisa) && (
                    <div className="alert alert-error" style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                      <span>
                        Credit limit ({selectedCustomerDetail.creditLimitDisplay}) will be exceeded.
                      </span>
                      <label style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 12 }}>
                        <input
                          type="checkbox"
                          checked={overrideCreditLimit}
                          onChange={(e) => setOverrideCreditLimit(e.target.checked)}
                        />
                        Owner Override Credit Limit
                      </label>
                      {overrideCreditLimit && (
                        <input
                          className="input"
                          placeholder="Mandatory owner override reason..."
                          value={creditLimitOverrideReason}
                          onChange={(e) => setCreditLimitOverrideReason(e.target.value)}
                        />
                      )}
                    </div>
                  )}
              </div>
            )}
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
            <CurrencyInput
              label="Invoice Discount (PKR)"
              value={invoiceDiscountPkr}
              required={false}
              onChange={(val) => {
                setClientRequestId(makeClientRequestId());
                setInvoiceDiscountPkr(val);
              }}
            />
            <CurrencyInput
              label={isCreditSale ? 'Cash Paid Now (PKR)' : 'Cash Received (PKR) *'}
              value={amountReceivedPkr}
              required={!isCreditSale}
              onChange={(val) => {
                setClientRequestId(makeClientRequestId());
                setAmountReceivedPkr(val);
              }}
            />
          </div>

          {/* Fast Counter Quick-Cash Buttons (UI-only shortcut to fill Cash Received) */}
          {cart.length > 0 && (
            <div className="pos-quick-cash-row">
              <span className="pos-quick-cash-label">Quick Cash:</span>
              <button
                type="button"
                className="pos-quick-cash-chip pos-quick-cash-exact"
                onClick={() => {
                  const netCashDue =
                    totals.grandTotal > totals.advApplied
                      ? totals.grandTotal - totals.advApplied
                      : 0n;
                  const whole = netCashDue / 100n;
                  const frac = netCashDue % 100n;
                  const exactStr =
                    frac === 0n
                      ? whole.toString()
                      : `${whole.toString()}.${frac.toString().padStart(2, '0')}`;
                  setClientRequestId(makeClientRequestId());
                  setAmountReceivedPkr(exactStr);
                }}
              >
                Exact
              </button>
              {['1000', '2000', '5000', '10000'].map((preset) => (
                <button
                  key={preset}
                  type="button"
                  className="pos-quick-cash-chip"
                  onClick={() => {
                    setClientRequestId(makeClientRequestId());
                    setAmountReceivedPkr(preset);
                  }}
                >
                  Rs. {Number(preset).toLocaleString()}
                </button>
              ))}
            </div>
          )}

          <input
            className="input"
            placeholder="Optional sale note..."
            value={notes}
            onChange={(e) => {
              setClientRequestId(makeClientRequestId());
              setNotes(e.target.value);
            }}
          />

          {/* Bold Counter Totals Display */}
          <div className="pos-totals-box">
            <div className="pos-totals-row">
              <span>Subtotal (after item discounts)</span>
              <strong className="tabular-nums">{formatPaisaToDisplay(totals.subtotal)}</strong>
            </div>
            <div className="pos-totals-row">
              <span>Invoice Discount</span>
              <span className="tabular-nums">−{formatPaisaToDisplay(totals.invDisc)}</span>
            </div>
            {totals.advApplied > 0n && (
              <div className="pos-totals-row">
                <span>Advance Applied</span>
                <span className="tabular-nums">−{formatPaisaToDisplay(totals.advApplied)}</span>
              </div>
            )}

            <div className="pos-payable-banner">
              <span className="pos-payable-label">Payable Total</span>
              <span className="pos-payable-amount tabular-nums">
                {formatPaisaToDisplay(totals.grandTotal)}
              </span>
            </div>

            {totals.creditDue > 0n && (
              <div className="pos-due-banner">
                <span>Credit / Udhaar Due</span>
                <strong className="tabular-nums">{formatPaisaToDisplay(totals.creditDue)}</strong>
              </div>
            )}
            {totals.change !== null && (
              <div className="pos-change-banner">
                <span>Change to Return</span>
                <strong className="tabular-nums">{formatPaisaToDisplay(totals.change)}</strong>
              </div>
            )}
          </div>

          <div className="pos-checkout-actions">
            <button
              type="button"
              className="btn pos-checkout-secondary"
              disabled={checkingOut || cart.length === 0}
              onClick={() => void handleCheckout(false)}
            >
              <ShoppingBag size={16} />
              {checkingOut ? 'Processing...' : 'Confirm Sale'}
            </button>
            <button
              type="button"
              className="btn btn-primary pos-checkout-primary"
              disabled={checkingOut || cart.length === 0}
              onClick={() => void handleCheckout(true)}
            >
              <Printer size={17} />
              {checkingOut ? 'Processing...' : 'Confirm & Print Receipt'}
            </button>
          </div>
        </div>
      </Card>
    </div>
  );
}
