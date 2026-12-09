import { useCallback, useEffect, useMemo, useState } from 'react';
import { Minus, Plus, Printer, ScanBarcode, Search, ShoppingBag, Trash2 } from 'lucide-react';
import { Badge } from '../../components/ui/Badge';
import { Card } from '../../components/ui/Card';
import { CurrencyInput } from '../../components/ui/CurrencyInput';
import { useBarcodeScanner } from '../../hooks/useBarcodeScanner';
import { formatPaisaToDisplay, tryParsePkrToPaisa, validatePkrInput } from '../../utils/currencyInput';
import type { InventoryItem, SaleRecord } from '../../types/ipc';

interface CartItem {
  variantId: string;
  sku: string;
  designName: string;
  designCode: string;
  sizeName: string;
  colorName: string;
  unitPricePaisa: bigint;
  unitPriceDisplay: string;
  availableQty: number;
  quantity: number;
  discountPkr: string;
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
  const [error, setError] = useState<string | null>(null);
  const [lastSale, setLastSale] = useState<SaleRecord | null>(null);
  const [printMessage, setPrintMessage] = useState<string | null>(null);
  const [printingReceipt, setPrintingReceipt] = useState(false);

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
    return () => {
      cancelled = true;
    };
  }, []);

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
      const gross = BigInt(c.quantity) * c.unitPricePaisa;
      const disc = tryParsePkrToPaisa(c.discountPkr) ?? 0n;
      subtotal += gross > disc ? gross - disc : 0n;
      itemDiscounts += disc;
    }
    const invDisc = tryParsePkrToPaisa(invoiceDiscountPkr) ?? 0n;
    const grandTotal = subtotal > invDisc ? subtotal - invDisc : 0n;
    const received = tryParsePkrToPaisa(amountReceivedPkr);
    const change = received !== null ? received - grandTotal : null;
    return { subtotal, itemDiscounts, invDisc, grandTotal, received, change };
  }, [cart, invoiceDiscountPkr, amountReceivedPkr]);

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

    const cashCheck = validatePkrInput(amountReceivedPkr, { required: true });
    if (!cashCheck.valid) {
      setError(`Cash received: ${cashCheck.error}`);
      return;
    }

    if (totals.received === null || totals.received < totals.grandTotal) {
      setError(
        `Cash received must be at least ${formatPaisaToDisplay(totals.grandTotal)}.`,
      );
      return;
    }

    setCheckingOut(true);
    try {
      const res = await window.poshak.sales.create({
        clientRequestId,
        invoiceDiscountPkr: invDiscCheck.normalizedForIpc ?? undefined,
        amountReceivedPkr: cashCheck.normalizedForIpc!,
        notes: notes.trim() || null,
        items: cart.map((c) => ({
          variantId: c.variantId,
          quantity: c.quantity,
          discountPkr: validatePkrInput(c.discountPkr, { required: false }).normalizedForIpc ?? undefined,
        })),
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
      setNotes('');
      setClientRequestId(makeClientRequestId());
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
                const discPaisa = tryParsePkrToPaisa(c.discountPkr) ?? 0n;
                const lineNet = BigInt(c.quantity) * c.unitPricePaisa - discPaisa;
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
                          {c.sku} · {c.unitPriceDisplay} each · Max {c.availableQty}
                        </div>
                      </div>
                      <strong>{formatPaisaToDisplay(lineNet)}</strong>
                    </div>

                    <div style={{ display: 'flex', gap: 8, alignItems: 'center', justifyContent: 'space-between' }}>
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

                      <div style={{ width: 130 }}>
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
              label="Cash Received (PKR) *"
              value={amountReceivedPkr}
              required={true}
              onChange={(val) => {
                setClientRequestId(makeClientRequestId());
                setAmountReceivedPkr(val);
              }}
            />
          </div>

          <input
            className="input"
            placeholder="Optional sale note..."
            value={notes}
            onChange={(e) => {
              setClientRequestId(makeClientRequestId());
              setNotes(e.target.value);
            }}
          />

          <div
            style={{
              border: '1px solid var(--border)',
              borderRadius: 8,
              padding: 12,
              background: 'var(--bg-subtle)',
              display: 'flex',
              flexDirection: 'column',
              gap: 4,
              fontSize: 13,
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between' }}>
              <span>Subtotal (after item discounts)</span>
              <strong>{formatPaisaToDisplay(totals.subtotal)}</strong>
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between' }}>
              <span>Invoice Discount</span>
              <span>-{formatPaisaToDisplay(totals.invDisc)}</span>
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 16, fontWeight: 700, marginTop: 4 }}>
              <span>Payable Total</span>
              <span>{formatPaisaToDisplay(totals.grandTotal)}</span>
            </div>
            {totals.change !== null && (
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  color: totals.change >= 0n ? '#15803d' : '#dc2626',
                  fontWeight: 600,
                }}
              >
                <span>{totals.change >= 0n ? 'Change to Return' : 'Shortfall'}</span>
                <span>{formatPaisaToDisplay(totals.change >= 0n ? totals.change : -totals.change)}</span>
              </div>
            )}
          </div>

          <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
            <button
              type="button"
              className="btn"
              disabled={checkingOut || cart.length === 0}
              onClick={() => void handleCheckout(false)}
            >
              <ShoppingBag size={15} />
              {checkingOut ? 'Processing...' : 'Confirm Sale'}
            </button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={checkingOut || cart.length === 0}
              onClick={() => void handleCheckout(true)}
            >
              <Printer size={15} />
              {checkingOut ? 'Processing...' : 'Confirm & Print Receipt'}
            </button>
          </div>
        </div>
      </Card>
    </div>
  );
}
