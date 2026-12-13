export interface IpcError {
  code: string;
  message: string;
}

export type IpcResult<T> =
  | { ok: true; data: T }
  | { ok: false; error: IpcError };

export interface AuthStatus {
  isSetupComplete: boolean;
  authenticated: boolean;
  user: { email: string } | null;
}

export interface SystemInfo {
  appName: string;
  version: string;
  platform: string;
  arch: string;
  isPackaged: boolean;
  userDataDir: string;
  dataDir: string;
  backupsDir: string;
  logsDir: string;
  imagesDir: string;
  dbFile: string;
}

export interface SystemHealth {
  status: 'ready' | 'degraded';
  offlineMode: boolean;
  databaseInitialized: boolean;
  directories: {
    userData: boolean;
    data: boolean;
    backups: boolean;
    logs: boolean;
    images: boolean;
  };
  checkedAt: string;
}

export interface AppSettingItem {
  key: string;
  label: string;
  category: string;
  valueType: 'string' | 'number' | 'boolean' | 'json';
  description: string | null;
  value: string;
  updatedAt: string | null;
}

export interface AuditCursor {
  createdAt: string;
  id: string;
}

export interface AuditLogItem {
  id: string;
  actorId: string;
  actorName: string;
  action: string;
  entityType: string;
  entityId: string | null;
  beforeJson: string | null;
  afterJson: string | null;
  metadataJson: string | null;
  createdAt: string;
}

export interface AuditLogPage {
  items: AuditLogItem[];
  nextCursor: AuditCursor | null;
}

export interface ProductCategoryItem {
  id: string;
  name: string;
  code: string;
  sortOrder: number;
  isActive: boolean;
}

export interface SizeOptionItem {
  id: string;
  name: string;
  code: string;
  sortOrder: number;
  isActive: boolean;
}

export interface ColorOptionItem {
  id: string;
  name: string;
  code: string;
  hexCode: string | null;
  isActive: boolean;
}

export interface ProductDesignItem {
  id: string;
  designCode: string;
  name: string;
  categoryId: string;
  categoryName: string;
  categoryCode: string;
  brand: string | null;
  fabric: string | null;
  season: string | null;
  description: string | null;
  imagePath: string | null;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export type BarcodeType = 'INTERNAL_CODE128' | 'SUPPLIER_MAPPED';
export type BarcodeSymbology = 'CODE128' | 'EAN13' | 'UPCA' | 'EAN8' | 'CODE39';
export type SupplierBarcodeSymbology = BarcodeSymbology;

export interface BarcodeItem {
  id: string;
  code: string;
  variantId: string;
  type: BarcodeType;
  symbology: BarcodeSymbology;
  isPrimary: boolean;
  isActive: boolean;
  assignedAt: string;
  deactivatedAt: string | null;
  replacedByCode: string | null;
  reason: string | null;
}

export interface BarcodeVariantSummary {
  id: string;
  sku: string;
  sellingPricePaisa: string;
  sellingPriceDisplay: string;
  isActive: boolean;
  designId: string;
  designCode: string;
  designName: string;
  designActive: boolean;
  sizeName: string;
  sizeCode: string;
  colorName: string;
  colorCode: string;
  colorHex: string | null;
}

export interface BarcodeLookupResult {
  status: 'FOUND_ACTIVE' | 'BARCODE_DEACTIVATED' | 'VARIANT_ARCHIVED' | 'UNKNOWN_BARCODE';
  code: string;
  barcode: BarcodeItem | null;
  variant: BarcodeVariantSummary | null;
}

export interface PrinterInfo {
  name: string;
  displayName: string;
  isDefault: boolean;
  status: number;
}

export interface PrintLabelItemPayload {
  code: string;
  symbology: BarcodeSymbology;
  productName: string;
  designCode: string;
  sizeName: string;
  colorName: string;
  sku: string;
  priceDisplay?: string;
  copies: number;
  svgMarkup: string;
}

export interface PrintLabelsResult {
  status: 'PRINTED' | 'CANCELLED';
  printedCount: number;
  widthMm: number;
  heightMm: number;
  reason?: string;
}

export type StockMovementType =
  | 'OPENING_STOCK'
  | 'STOCK_RECEIVED'
  | 'STOCK_ADJUSTMENT_IN'
  | 'STOCK_ADJUSTMENT_OUT'
  | 'STOCK_OUT';

export type CostStatus = 'KNOWN' | 'UNKNOWN';

export interface InventoryItem {
  id: string;
  sku: string;
  sellingPricePaisa: string;
  sellingPricePkr: string;
  customThreshold: number | null;
  effectiveThreshold: number;
  isLowStock: boolean;
  isActive: boolean;
  designId: string;
  designCode: string;
  designName: string;
  sizeName: string;
  sizeCode: string;
  colorName: string;
  colorCode: string;
  colorHex: string | null;
  availableQty: number;
  knownCostValuePaisa: string;
  knownCostValuePkr: string;
  unknownCostUnits: number;
  activeBatchCount: number;
  createdAt: string;
}

export interface InventoryPage {
  globalDefaultThreshold: number;
  items: InventoryItem[];
  nextCursor: AuditCursor | null;
}

export interface StockBatchItem {
  id: string;
  variantId: string;
  sourceType: string;
  sourceRef: string | null;
  importBatchId: string | null;
  receivedQty: number;
  remainingQty: number;
  costStatus: CostStatus;
  costPerUnitPaisa: string | null;
  costPerUnitDisplay: string;
  receivedAt: string;
  notes: string | null;
}

export interface VariantBatchesResult {
  variantId: string;
  sku: string;
  designCode: string;
  designName: string;
  sizeName: string;
  colorName: string;
  customThreshold: number | null;
  effectiveThreshold: number;
  globalDefaultThreshold: number;
  batches: StockBatchItem[];
}

export interface StockMovementItem {
  id: string;
  variantId: string;
  batchId: string;
  sku: string | null;
  designName: string | null;
  designCode: string | null;
  sizeName: string | null;
  colorName: string | null;
  movementType: StockMovementType;
  quantityDelta: number;
  costStatus: CostStatus;
  unitCostPaisa: string | null;
  unitCostDisplay: string;
  reason: string;
  referenceType: string | null;
  referenceId: string | null;
  actorId: string;
  actorName: string;
  createdAt: string;
}

export interface StockMovementsPage {
  items: StockMovementItem[];
  nextCursor: AuditCursor | null;
}

export interface StockIntegrityReport {
  ok: boolean;
  checkedVariants: number;
  globalBatchRemaining: number;
  globalMovementNet: number;
  discrepancies: Array<{
    variantId: string;
    sku: string;
    batchRemaining: number;
    movementNet: number;
    delta: number;
  }>;
}

export interface OpeningStockStatus {
  isInitialized: boolean;
  importCount: number;
  lastImport: {
    id: string;
    fileName: string;
    importKind: string;
    totalRows: number;
    totalUnits: number;
    knownCostTotalPaisa: string;
    knownCostTotalDisplay: string;
    unknownCostUnits: number;
    actorName: string;
    createdAt: string;
  } | null;
}

export interface OpeningStockPreviewResult {
  fileName: string;
  fileSha256: string;
  duplicateFile: { id: string; fileName: string; createdAt: string } | null;
  isInitialized: boolean;
  variantsWithExistingOpeningStock: number;
  totalDataRows: number;
  validRows: Array<{
    rowNumber: number;
    variantId: string;
    sku: string;
    designCode: string;
    designName: string;
    sizeName: string;
    colorName: string;
    barcode: string | null;
    quantity: number;
    costStatus: CostStatus;
    costPerUnitPaisa: string | null;
    costPerUnitDisplay: string;
    notes: string | null;
    alreadyHasOpeningStock: boolean;
  }>;
  errorRows: Array<{
    rowNumber: number;
    barcode: string | null;
    sku: string | null;
    code: string;
    message: string;
  }>;
  summary: {
    totalValidRows: number;
    totalErrorRows: number;
    totalUnits: number;
    knownCostTotalPaisa: string;
    knownCostTotalDisplay: string;
    unknownCostUnits: number;
  };
}

export interface OpeningStockCommitResult {
  importId: string;
  importKind: string;
  totalRows: number;
  totalUnits: number;
  knownCostTotalPaisa: string;
  knownCostTotalDisplay: string;
  unknownCostUnits: number;
}

export type SupplierPaymentMethod = 'CASH' | 'BANK_TRANSFER' | 'CHEQUE';

export type SupplierLedgerEntryType =
  | 'PURCHASE_INVOICE'
  | 'PURCHASE_VOID'
  | 'SUPPLIER_PAYMENT'
  | 'PAYMENT_REVERSAL'
  | 'PURCHASE_RETURN_CREDIT'
  | 'ADVANCE_REFUND';

export interface SupplierItem {
  id: string;
  supplierCode: string | null;
  name: string;
  phone: string | null;
  email: string | null;
  address: string | null;
  notes: string | null;
  isActive: boolean;
  invoiceCount: number;
  totalInvoiceDuePaisa: string;
  totalInvoiceDueDisplay: string;
  availableAdvancePaisa: string;
  availableAdvanceDisplay: string;
  availableReturnCreditPaisa: string;
  availableReturnCreditDisplay: string;
  netPayablePaisa: string;
  netPayableDisplay: string;
  createdAt: string;
  updatedAt: string;
}

export interface SupplierDetail extends SupplierItem {
  unpaidInvoices: Array<{
    id: string;
    invoiceNo: string;
    supplierInvoiceNo: string | null;
    invoiceDate: string;
    grandTotalPaisa: string;
    grandTotalDisplay: string;
    totalSettledPaisa: string;
    remainingDuePaisa: string;
    remainingDueDisplay: string;
  }>;
  availableAdvances: Array<{
    paymentId: string;
    paymentNo: string;
    method: SupplierPaymentMethod;
    paidAt: string;
    availableAdvancePaisa: string;
    availableAdvanceDisplay: string;
  }>;
  availableReturnCredits: Array<{
    purchaseReturnId: string;
    returnNo: string;
    originalPurchaseInvoiceId: string;
    returnedAt: string;
    availableCreditPaisa: string;
    availableCreditDisplay: string;
  }>;
  recentInvoices: Array<{
    id: string;
    invoiceNo: string | null;
    supplierInvoiceNo: string | null;
    invoiceDate: string;
    status: PurchaseInvoiceStatus;
    grandTotalPaisa: string;
    remainingDuePaisa?: string;
    createdAt: string;
  }>;
}

export interface SupplierPayablesSummary {
  totalSuppliers: number;
  activeSupplierCount: number;
  suppliersWithPayableCount: number;
  totalInvoiceDuePaisa: string;
  totalInvoiceDueDisplay: string;
  totalAvailableAdvancePaisa: string;
  totalAvailableAdvanceDisplay: string;
  totalAvailableReturnCreditPaisa: string;
  totalAvailableReturnCreditDisplay: string;
  totalNetPayablePaisa: string;
  totalNetPayableDisplay: string;
}

export interface SupplierPaymentRecord {
  id: string;
  paymentNo: string;
  supplierId: string;
  supplierCode: string | null;
  supplierName: string | null;
  type: 'INVOICE_PAYMENT' | 'ADVANCE';
  method: SupplierPaymentMethod;
  amountPaisa: string;
  amountDisplay: string;
  unallocatedPaisa: string;
  unallocatedDisplay: string;
  availableAdvancePaisa?: string;
  availableAdvanceDisplay?: string;
  maxReversiblePaisa?: string;
  maxReversibleDisplay?: string;
  referenceNo: string | null;
  notes: string | null;
  paidAt: string;
  actorId: string;
  actorName: string;
  allocations: Array<{
    id: string;
    purchaseInvoiceId: string;
    invoiceNo: string;
    allocatedPaisa: string;
    allocatedDisplay: string;
    reversedPaisa: string;
    reversedDisplay: string;
    remainingAllocatedPaisa: string;
    remainingAllocatedDisplay: string;
    createdAt: string;
  }>;
  reversals: Array<{
    id: string;
    reversalNo: string;
    reversalAmountPaisa: string;
    reversalAmountDisplay: string;
    unallocatedReversedPaisa: string;
    unallocatedReversedDisplay: string;
    reason: string;
    reversedAt: string;
    actorId: string;
    actorName: string;
  }>;
  createdAt: string;
}

export interface SupplierPaymentPage {
  items: SupplierPaymentRecord[];
  nextCursor: { paidAt: string; id: string } | null;
}

export interface SupplierLedgerStatement {
  supplier: {
    id: string;
    supplierCode: string | null;
    name: string;
    phone: string | null;
  };
  openingBalancePaisa: string;
  openingBalanceDisplay: string;
  closingBalancePaisa: string;
  closingBalanceDisplay: string;
  currentSummary: {
    totalInvoiceDuePaisa: string;
    totalInvoiceDueDisplay: string;
    availableAdvancePaisa: string;
    availableAdvanceDisplay: string;
    availableReturnCreditPaisa: string;
    availableReturnCreditDisplay: string;
    netPayablePaisa: string;
    netPayableDisplay: string;
  };
  items: Array<{
    id: string;
    supplierId: string;
    entryType: SupplierLedgerEntryType;
    referenceType: string;
    referenceId: string;
    debitPaisa: string;
    debitDisplay: string;
    creditPaisa: string;
    creditDisplay: string;
    runningPayablePaisa: string;
    runningPayableDisplay: string;
    description: string;
    occurredAt: string;
    actorId: string;
    actorName: string;
  }>;
  nextCursor: { occurredAt: string; id: string } | null;
}

export interface PurchaseReturnContext {
  purchaseInvoiceId: string;
  invoiceNo: string;
  supplierId: string;
  supplierCode: string | null;
  supplierName: string;
  supplierIsActive: boolean;
  grandTotalPaisa: string;
  grandTotalDisplay: string;
  remainingDuePaisa: string;
  remainingDueDisplay: string;
  items: Array<{
    purchaseInvoiceItemId: string;
    variantId: string;
    sku: string;
    designName: string;
    sizeName: string;
    colorName: string;
    purchasedQuantity: number;
    alreadyReturnedQty: number;
    eligibleReturnableQty: number;
    unitCostPaisa: string;
    unitCostDisplay: string;
    batches: Array<{
      stockBatchId: string;
      allocatedQuantity: number;
      batchRemainingQty: number;
      batchReturnedQty: number;
      eligibleReturnableQty: number;
      unitCostPaisa: string;
      unitCostDisplay: string;
    }>;
  }>;
}

export interface PurchaseReturnRecord {
  id: string;
  returnNo: string;
  originalPurchaseInvoiceId: string;
  originalInvoiceNo: string;
  supplierId: string;
  supplierCode: string | null;
  supplierName: string | null;
  status: string;
  totalReturnValuePaisa: string;
  totalReturnValueDisplay: string;
  supplierCreditPaisa: string;
  supplierCreditDisplay: string;
  cashRefundPaisa: string;
  cashRefundDisplay: string;
  availableCreditPaisa: string;
  availableCreditDisplay: string;
  reason: string;
  notes: string | null;
  returnedAt: string;
  actorId: string;
  actorName: string;
  items: Array<{
    id: string;
    originalPurchaseItemId: string;
    variantId: string;
    sku: string | null;
    designName: string | null;
    sizeName: string | null;
    colorName: string | null;
    quantity: number;
    unitCostPaisa: string;
    unitCostDisplay: string;
    lineReturnValuePaisa: string;
    lineReturnValueDisplay: string;
    batchMovements: Array<{
      id: string;
      stockBatchId: string;
      stockMovementId: string;
      quantity: number;
      unitCostPaisa: string;
      totalCostPaisa: string;
    }>;
  }>;
  settlements: Array<{
    id: string;
    direction: string;
    method: string;
    amountPaisa: string;
    amountDisplay: string;
    referenceNo: string | null;
    settledAt: string;
  }>;
  creditAllocations: Array<{
    id: string;
    targetPurchaseInvoiceId: string;
    targetInvoiceNo: string;
    allocatedPaisa: string;
    allocatedDisplay: string;
    reversedPaisa: string;
    remainingAllocatedPaisa: string;
    allocatedAt: string;
  }>;
  createdAt: string;
}

export interface PurchaseReturnPage {
  items: PurchaseReturnRecord[];
  nextCursor: { returnedAt: string; id: string } | null;
}

export interface SupplierPage {
  items: SupplierItem[];
  nextCursor: { name: string; id: string } | null;
}

export type PurchaseInvoiceStatus = 'DRAFT' | 'CONFIRMED' | 'VOIDED';

export interface PurchaseLineInput {
  variantId: string;
  quantity: number;
  unitCostPkr: string;
  discountPkr?: string;
}

export interface PurchaseDraftPayload {
  supplierId: string;
  supplierInvoiceNo?: string | null;
  invoiceDate?: string;
  invoiceDiscountPkr?: string;
  notes?: string | null;
  items: PurchaseLineInput[];
}

export interface PurchaseInvoiceLineRecord {
  id: string;
  variantId: string;
  sku: string | null;
  designName: string | null;
  designCode: string | null;
  sizeName: string | null;
  colorName: string | null;
  sortOrder: number;
  quantity: number;
  unitCostPaisa: string;
  unitCostDisplay: string;
  discountPaisa: string;
  discountDisplay: string;
  lineTotalPaisa: string;
  lineTotalDisplay: string;
  batchAllocations: Array<{
    id: string;
    stockBatchId: string;
    allocatedQuantity: number;
    allocatedCostPaisa: string;
    allocatedCostDisplay: string;
    remainingQty: number | null;
    receivedQty: number | null;
  }>;
}

export interface PurchaseInvoiceItemRecord {
  id: string;
  invoiceNo: string | null;
  supplierId: string;
  supplierName: string | null;
  supplierInvoiceNo: string | null;
  invoiceDate: string;
  status: PurchaseInvoiceStatus;
  subtotalPaisa: string;
  subtotalDisplay: string;
  itemDiscountTotalPaisa: string;
  itemDiscountTotalDisplay: string;
  invoiceDiscountPaisa: string;
  invoiceDiscountDisplay: string;
  grandTotalPaisa: string;
  grandTotalDisplay: string;
  paidPaisa: string;
  paymentStatus: string;
  notes: string | null;
  voidReason: string | null;
  confirmedAt: string | null;
  voidedAt: string | null;
  actorId: string;
  actorName: string;
  itemCount: number;
  items?: PurchaseInvoiceLineRecord[];
  createdAt: string;
  updatedAt: string;
}

export interface PurchaseInvoicePage {
  items: PurchaseInvoiceItemRecord[];
  nextCursor: AuditCursor | null;
}

export interface PosBarcodeLookupResult extends BarcodeLookupResult {
  availableQty: number;
}

export interface SaleItemRecord {
  id: string;
  variantId: string;
  sortOrder: number;
  skuSnapshot: string;
  productNameSnapshot: string;
  sizeSnapshot: string;
  colorSnapshot: string;
  quantity: number;
  unitPricePaisa: string;
  unitPriceDisplay: string;
  discountPaisa: string;
  discountDisplay: string;
  lineTotalPaisa: string;
  lineTotalDisplay: string;
  allocatedInvoiceDiscountPaisa: string;
  finalLineNetPaisa: string;
  finalLineNetDisplay: string;
  knownCogsPaisa: string;
  unknownCostUnits: number;
  costSlices: Array<{
    id: string;
    batchId: string;
    movementId: string;
    quantity: number;
    costStatus: CostStatus;
    unitCostPaisa: string | null;
  }>;
}

export interface SalePaymentRecord {
  id: string;
  method: 'CASH';
  status: 'PAID';
  amountDuePaisa: string;
  amountDueDisplay: string;
  amountReceivedPaisa: string;
  amountReceivedDisplay: string;
  changeReturnedPaisa: string;
  changeReturnedDisplay: string;
  paidAt: string;
}

export interface SaleRecord {
  id: string;
  invoiceNo: string;
  clientRequestId: string | null;
  customerId: string | null;
  customerCode: string | null;
  customerName: string | null;
  status: 'COMPLETED';
  subtotalPaisa: string;
  subtotalDisplay: string;
  itemDiscountTotalPaisa: string;
  itemDiscountTotalDisplay: string;
  invoiceDiscountPaisa: string;
  invoiceDiscountDisplay: string;
  grandTotalPaisa: string;
  grandTotalDisplay: string;
  creditAmountPaisa: string;
  creditAmountDisplay: string;
  advanceAppliedPaisa: string;
  advanceAppliedDisplay: string;
  initialRemainingDuePaisa: string;
  initialRemainingDueDisplay: string;
  knownCogsPaisa: string;
  knownCogsDisplay: string;
  unknownCostUnits: number;
  notes: string | null;
  soldAt: string;
  actorId: string;
  actorName: string;
  items: SaleItemRecord[];
  payments: SalePaymentRecord[];
  createdAt: string;
}

export interface SalePage {
  items: SaleRecord[];
  nextCursor: AuditCursor | null;
}

export interface PrintReceiptResult {
  status: 'PRINTED' | 'CANCELLED';
  invoiceNo: string;
  paperWidthMm: 58 | 80;
  isReprint: boolean;
  reason?: string;
}

export type ReturnType = 'RETURN' | 'EXCHANGE';
export type ReturnCondition = 'SALEABLE' | 'DAMAGED' | 'DEFECTIVE';
export type ReturnSettlementType =
  | 'CASH_REFUND'
  | 'CUSTOMER_CREDIT'
  | 'MIXED_CREDIT_AND_CASH_REFUND'
  | 'CASH_ADDITIONAL_PAYMENT'
  | 'EVEN_EXCHANGE'
  | 'NO_CASH_MOVEMENT';
export type RefundSettlementMode =
  | 'CASH_REFUND'
  | 'CUSTOMER_CREDIT'
  | 'MIXED'
  | 'AUTO_CREDIT_THEN_CASH';
export type ReturnCreditAllocationMode =
  | 'SOURCE_THEN_FIFO'
  | 'SOURCE_ONLY'
  | 'MANUAL'
  | 'UNALLOCATED';
export type DamagedStockStatus = 'QUARANTINED' | 'WRITTEN_OFF' | 'RETURNED_TO_SUPPLIER';

export interface SaleReturnContextItem {
  saleItemId: string;
  variantId: string;
  skuSnapshot: string;
  productNameSnapshot: string;
  sizeSnapshot: string;
  colorSnapshot: string;
  soldQuantity: number;
  alreadyReturnedQuantity: number;
  remainingReturnableQuantity: number;
  unitPricePaisa: string;
  unitPriceDisplay: string;
  finalLineNetPaisa: string;
  finalLineNetDisplay: string;
  alreadyRefundedPaisa: string;
  remainingRefundablePaisa: string;
  remainingRefundableDisplay: string;
}

export interface SaleReturnContext {
  saleId: string;
  invoiceNo: string;
  customer: {
    customerId: string;
    customerCode: string;
    customerName: string;
    totalInvoiceDuePaisa: string;
    totalInvoiceDueDisplay: string;
  } | null;
  soldAt: string;
  grandTotalPaisa: string;
  grandTotalDisplay: string;
  items: SaleReturnContextItem[];
  priorReturns: Array<{
    id: string;
    returnNo: string;
    type: ReturnType;
    settlementType: ReturnSettlementType;
    totalReturnValueDisplay: string;
    totalReplacementValueDisplay: string;
    processedAt: string;
  }>;
}

export interface DamagedStockTransitionRecord {
  id: string;
  fromStatus: DamagedStockStatus | null;
  toStatus: DamagedStockStatus;
  reason: string;
  actorId: string;
  actorName: string;
  transitionedAt: string;
}

export interface DamagedStockRecordItem {
  id: string;
  salesReturnItemId: string;
  variantId: string;
  condition: 'DAMAGED' | 'DEFECTIVE';
  quantity: number;
  knownCostPaisa: string;
  knownCostDisplay: string;
  unknownCostUnits: number;
  status: DamagedStockStatus;
  notes: string | null;
  actorId: string;
  actorName: string;
  createdAt: string;
  updatedAt: string;
  variant?: {
    id: string;
    sku: string;
    sizeName: string;
    colorName: string;
    designName: string;
  };
  returnNo?: string;
  salesReturnId?: string;
  transitions: DamagedStockTransitionRecord[];
}

export interface DamagedStockPage {
  items: DamagedStockRecordItem[];
  nextCursor: AuditCursor | null;
}

export interface SalesReturnRecord {
  id: string;
  returnNo: string;
  clientRequestId: string | null;
  originalSaleId: string;
  originalInvoiceNo: string;
  originalSoldAt: string | null;
  type: ReturnType;
  status: 'COMPLETED';
  totalReturnValuePaisa: string;
  totalReturnValueDisplay: string;
  totalReplacementValuePaisa: string;
  totalReplacementValueDisplay: string;
  netDifferencePaisa: string;
  netDifferenceDisplay: string;
  settlementType: ReturnSettlementType;
  customerId: string | null;
  customerCode: string | null;
  customerName: string | null;
  cashRefundPaisa: string;
  cashRefundDisplay: string;
  customerCreditPaisa: string;
  customerCreditDisplay: string;
  cashReceivedPaisa: string;
  cashReceivedDisplay: string;
  changeReturnedPaisa: string;
  changeReturnedDisplay: string;
  knownReturnedCogsPaisa: string;
  knownReturnedCogsDisplay: string;
  unknownReturnedCostUnits: number;
  knownReplacementCogsPaisa: string;
  knownReplacementCogsDisplay: string;
  unknownReplacementCostUnits: number;
  reason: string;
  notes: string | null;
  processedAt: string;
  actorId: string;
  actorName: string;
  createdAt: string;
  items: Array<{
    id: string;
    originalSaleItemId: string;
    variantId: string;
    skuSnapshot: string;
    productNameSnapshot: string;
    sizeSnapshot: string;
    colorSnapshot: string;
    quantity: number;
    condition: ReturnCondition;
    refundAmountPaisa: string;
    refundAmountDisplay: string;
    knownCostRestoredPaisa: string;
    knownCostRestoredDisplay: string;
    unknownCostRestoredUnits: number;
    damagedStockRecord: DamagedStockRecordItem | null;
  }>;
  exchangeItems: Array<{
    id: string;
    variantId: string;
    sortOrder: number;
    skuSnapshot: string;
    productNameSnapshot: string;
    sizeSnapshot: string;
    colorSnapshot: string;
    quantity: number;
    unitPricePaisa: string;
    unitPriceDisplay: string;
    discountPaisa: string;
    discountDisplay: string;
    lineTotalPaisa: string;
    lineTotalDisplay: string;
  }>;
  settlements?: Array<{
    id: string;
    direction: 'OUTBOUND_REFUND' | 'ACCOUNT_CREDIT' | 'INBOUND_PAYMENT' | 'NONE';
    method: 'CASH' | 'CUSTOMER_CREDIT' | 'NONE';
    settlementAmountPaisa: string;
    settlementAmountDisplay: string;
    cashTenderedPaisa: string;
    cashTenderedDisplay: string;
    changeReturnedPaisa: string;
    changeReturnedDisplay: string;
    settledAt: string;
    actorId: string;
    actorName: string;
  }>;
  creditAllocations?: Array<{
    id: string;
    sourceSaleId: string;
    targetSaleId: string;
    targetInvoiceNo: string;
    allocatedPaisa: string;
    allocatedDisplay: string;
  }>;
  settlement: {
    id: string;
    direction: 'OUTBOUND_REFUND' | 'ACCOUNT_CREDIT' | 'INBOUND_PAYMENT' | 'NONE';
    method: 'CASH' | 'CUSTOMER_CREDIT' | 'NONE';
    settlementAmountPaisa: string;
    settlementAmountDisplay: string;
    cashTenderedPaisa: string;
    cashTenderedDisplay: string;
    changeReturnedPaisa: string;
    changeReturnedDisplay: string;
    settledAt: string;
    actorId: string;
    actorName: string;
  } | null;
}

export interface CustomerItem {
  id: string;
  customerCode: string;
  name: string;
  phone: string | null;
  email: string | null;
  address: string | null;
  notes: string | null;
  creditLimitPaisa: string | null;
  creditLimitDisplay: string | null;
  isActive: boolean;
  totalInvoiceDuePaisa: string;
  totalInvoiceDueDisplay: string;
  availableAdvancePaisa: string;
  availableAdvanceDisplay: string;
  netBalancePaisa: string;
  netBalanceDisplay: string;
  createdAt: string;
  updatedAt: string;
}

export interface CustomerPage {
  items: CustomerItem[];
  nextCursor: { name: string; id: string } | null;
}

export interface CustomerDetail extends CustomerItem {
  paymentAdvanceAvailablePaisa: string;
  paymentAdvanceAvailableDisplay: string;
  returnCreditAvailablePaisa: string;
  returnCreditAvailableDisplay: string;
  unpaidInvoices: Array<{
    saleId: string;
    invoiceNo: string;
    soldAt: string;
    grandTotalPaisa: string;
    grandTotalDisplay: string;
    creditAmountPaisa: string;
    creditAmountDisplay: string;
    remainingDuePaisa: string;
    remainingDueDisplay: string;
  }>;
  availablePaymentAdvances: Array<{
    paymentId: string;
    receiptNo: string;
    receivedAt: string;
    availableAdvancePaisa: string;
    availableAdvanceDisplay: string;
  }>;
  availableReturnCredits: Array<{
    salesReturnId: string;
    returnNo: string;
    originalSaleId: string;
    processedAt: string;
    availableCreditPaisa: string;
    availableCreditDisplay: string;
  }>;
}

export interface CustomerReceivablesSummary {
  totalCustomers: number;
  customersWithPendingDebt: number;
  totalReceivablePaisa: string;
  totalReceivableDisplay: string;
  totalAdvanceLiabilityPaisa: string;
  totalAdvanceLiabilityDisplay: string;
}

export interface CustomerPaymentRecord {
  id: string;
  receiptNo: string;
  clientRequestId: string | null;
  customerId: string;
  customerName: string;
  customerCode: string;
  type: 'PAYMENT' | 'ADVANCE_DEPOSIT';
  method: 'CASH';
  amountPaisa: string;
  amountDisplay: string;
  cashTenderedPaisa: string;
  cashTenderedDisplay: string;
  changeReturnedPaisa: string;
  changeReturnedDisplay: string;
  unallocatedPaisa: string;
  unallocatedDisplay: string;
  referenceNo: string | null;
  notes: string | null;
  receivedAt: string;
  actorId: string;
  actorName: string;
  allocations: Array<{
    id: string;
    saleId: string;
    invoiceNo: string;
    allocatedPaisa: string;
    allocatedDisplay: string;
  }>;
  reversals: Array<{
    id: string;
    reversalNo: string;
    reversalAmountPaisa: string;
    reversalAmountDisplay: string;
    unallocatedReversedPaisa: string;
    reason: string;
    reversedAt: string;
    actorName: string;
  }>;
}

export interface CustomerPaymentPage {
  items: CustomerPaymentRecord[];
  nextCursor: { receivedAt: string; id: string } | null;
}

export interface CustomerLedgerEntryRecord {
  id: string;
  entryType:
    | 'OPENING_BALANCE'
    | 'CREDIT_SALE'
    | 'POS_PAYMENT'
    | 'CUSTOMER_PAYMENT'
    | 'PAYMENT_REVERSAL'
    | 'RETURN_CREDIT'
    | 'ADVANCE_REFUND';
  referenceType: string;
  referenceId: string;
  debitPaisa: string;
  debitDisplay: string;
  creditPaisa: string;
  creditDisplay: string;
  runningBalancePaisa: string;
  runningBalanceDisplay: string;
  balanceDirection: 'DR' | 'CR' | 'NIL';
  description: string;
  occurredAt: string;
  actorName: string;
}

export interface CustomerLedgerStatement {
  customer: {
    id: string;
    customerCode: string;
    name: string;
    phone: string | null;
  };
  openingBalancePaisa: string;
  openingBalanceDisplay: string;
  totalDebitsPaisa: string;
  totalDebitsDisplay: string;
  totalCreditsPaisa: string;
  totalCreditsDisplay: string;
  closingBalancePaisa: string;
  closingBalanceDisplay: string;
  items: CustomerLedgerEntryRecord[];
  nextCursor: { occurredAt: string; id: string } | null;
}

export interface SalesReturnPage {
  items: SalesReturnRecord[];
  nextCursor: { processedAt: string; id: string } | null;
}

export interface ProductDesignPage {
  items: ProductDesignItem[];
  nextCursor: AuditCursor | null;
}

export interface ProductVariantItem {
  id: string;
  designId: string;
  designCode: string;
  designName: string;
  designActive: boolean;
  sizeId: string;
  sizeName: string;
  sizeCode: string;
  sizeActive: boolean;
  colorId: string;
  colorName: string;
  colorCode: string;
  colorHex: string | null;
  colorActive: boolean;
  sku: string;
  sellingPricePaisa: string;
  sellingPricePkr: string;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export type BarcodeType = 'INTERNAL_CODE128' | 'SUPPLIER_MAPPED';
export type BarcodeSymbology = 'CODE128' | 'EAN13' | 'UPCA' | 'EAN8' | 'CODE39';
export type SupplierBarcodeSymbology = BarcodeSymbology;

export interface BarcodeItem {
  id: string;
  code: string;
  variantId: string;
  type: BarcodeType;
  symbology: BarcodeSymbology;
  isPrimary: boolean;
  isActive: boolean;
  assignedAt: string;
  deactivatedAt: string | null;
  replacedByCode: string | null;
  reason: string | null;
}

export interface BarcodeVariantSummary {
  id: string;
  sku: string;
  sellingPricePaisa: string;
  sellingPriceDisplay: string;
  isActive: boolean;
  designId: string;
  designCode: string;
  designName: string;
  designActive: boolean;
  sizeName: string;
  sizeCode: string;
  colorName: string;
  colorCode: string;
  colorHex: string | null;
}

export interface BarcodeLookupResult {
  status: 'FOUND_ACTIVE' | 'BARCODE_DEACTIVATED' | 'VARIANT_ARCHIVED' | 'UNKNOWN_BARCODE';
  code: string;
  barcode: BarcodeItem | null;
  variant: BarcodeVariantSummary | null;
}

export interface PrinterInfo {
  name: string;
  displayName: string;
  isDefault: boolean;
  status: number;
}

export interface PrintLabelItemPayload {
  code: string;
  symbology: BarcodeSymbology;
  productName: string;
  designCode: string;
  sizeName: string;
  colorName: string;
  sku: string;
  priceDisplay?: string;
  copies: number;
  svgMarkup: string;
}

export interface PrintLabelsResult {
  status: 'PRINTED' | 'CANCELLED';
  printedCount: number;
  widthMm: number;
  heightMm: number;
  reason?: string;
}

export type StockMovementType =
  | 'OPENING_STOCK'
  | 'STOCK_RECEIVED'
  | 'STOCK_ADJUSTMENT_IN'
  | 'STOCK_ADJUSTMENT_OUT'
  | 'STOCK_OUT';

export type CostStatus = 'KNOWN' | 'UNKNOWN';

export interface InventoryItem {
  id: string;
  sku: string;
  sellingPricePaisa: string;
  sellingPricePkr: string;
  customThreshold: number | null;
  effectiveThreshold: number;
  isLowStock: boolean;
  isActive: boolean;
  designId: string;
  designCode: string;
  designName: string;
  sizeName: string;
  sizeCode: string;
  colorName: string;
  colorCode: string;
  colorHex: string | null;
  availableQty: number;
  knownCostValuePaisa: string;
  knownCostValuePkr: string;
  unknownCostUnits: number;
  activeBatchCount: number;
  createdAt: string;
}

export interface InventoryPage {
  globalDefaultThreshold: number;
  items: InventoryItem[];
  nextCursor: AuditCursor | null;
}

export interface StockBatchItem {
  id: string;
  variantId: string;
  sourceType: string;
  sourceRef: string | null;
  importBatchId: string | null;
  receivedQty: number;
  remainingQty: number;
  costStatus: CostStatus;
  costPerUnitPaisa: string | null;
  costPerUnitDisplay: string;
  receivedAt: string;
  notes: string | null;
}

export interface VariantBatchesResult {
  variantId: string;
  sku: string;
  designCode: string;
  designName: string;
  sizeName: string;
  colorName: string;
  customThreshold: number | null;
  effectiveThreshold: number;
  globalDefaultThreshold: number;
  batches: StockBatchItem[];
}

export interface StockMovementItem {
  id: string;
  variantId: string;
  batchId: string;
  sku: string | null;
  designName: string | null;
  designCode: string | null;
  sizeName: string | null;
  colorName: string | null;
  movementType: StockMovementType;
  quantityDelta: number;
  costStatus: CostStatus;
  unitCostPaisa: string | null;
  unitCostDisplay: string;
  reason: string;
  referenceType: string | null;
  referenceId: string | null;
  actorId: string;
  actorName: string;
  createdAt: string;
}

export interface StockMovementsPage {
  items: StockMovementItem[];
  nextCursor: AuditCursor | null;
}

export interface StockIntegrityReport {
  ok: boolean;
  checkedVariants: number;
  globalBatchRemaining: number;
  globalMovementNet: number;
  discrepancies: Array<{
    variantId: string;
    sku: string;
    batchRemaining: number;
    movementNet: number;
    delta: number;
  }>;
}

export interface OpeningStockStatus {
  isInitialized: boolean;
  importCount: number;
  lastImport: {
    id: string;
    fileName: string;
    importKind: string;
    totalRows: number;
    totalUnits: number;
    knownCostTotalPaisa: string;
    knownCostTotalDisplay: string;
    unknownCostUnits: number;
    actorName: string;
    createdAt: string;
  } | null;
}

export interface OpeningStockPreviewResult {
  fileName: string;
  fileSha256: string;
  duplicateFile: { id: string; fileName: string; createdAt: string } | null;
  isInitialized: boolean;
  variantsWithExistingOpeningStock: number;
  totalDataRows: number;
  validRows: Array<{
    rowNumber: number;
    variantId: string;
    sku: string;
    designCode: string;
    designName: string;
    sizeName: string;
    colorName: string;
    barcode: string | null;
    quantity: number;
    costStatus: CostStatus;
    costPerUnitPaisa: string | null;
    costPerUnitDisplay: string;
    notes: string | null;
    alreadyHasOpeningStock: boolean;
  }>;
  errorRows: Array<{
    rowNumber: number;
    barcode: string | null;
    sku: string | null;
    code: string;
    message: string;
  }>;
  summary: {
    totalValidRows: number;
    totalErrorRows: number;
    totalUnits: number;
    knownCostTotalPaisa: string;
    knownCostTotalDisplay: string;
    unknownCostUnits: number;
  };
}

export interface OpeningStockCommitResult {
  importId: string;
  importKind: string;
  totalRows: number;
  totalUnits: number;
  knownCostTotalPaisa: string;
  knownCostTotalDisplay: string;
  unknownCostUnits: number;
}

export type SupplierPaymentMethod = 'CASH' | 'BANK_TRANSFER' | 'CHEQUE';

export type SupplierLedgerEntryType =
  | 'PURCHASE_INVOICE'
  | 'PURCHASE_VOID'
  | 'SUPPLIER_PAYMENT'
  | 'PAYMENT_REVERSAL'
  | 'PURCHASE_RETURN_CREDIT'
  | 'ADVANCE_REFUND';

export interface SupplierItem {
  id: string;
  supplierCode: string | null;
  name: string;
  phone: string | null;
  email: string | null;
  address: string | null;
  notes: string | null;
  isActive: boolean;
  invoiceCount: number;
  totalInvoiceDuePaisa: string;
  totalInvoiceDueDisplay: string;
  availableAdvancePaisa: string;
  availableAdvanceDisplay: string;
  availableReturnCreditPaisa: string;
  availableReturnCreditDisplay: string;
  netPayablePaisa: string;
  netPayableDisplay: string;
  createdAt: string;
  updatedAt: string;
}

export interface SupplierDetail extends SupplierItem {
  unpaidInvoices: Array<{
    id: string;
    invoiceNo: string;
    supplierInvoiceNo: string | null;
    invoiceDate: string;
    grandTotalPaisa: string;
    grandTotalDisplay: string;
    totalSettledPaisa: string;
    remainingDuePaisa: string;
    remainingDueDisplay: string;
  }>;
  availableAdvances: Array<{
    paymentId: string;
    paymentNo: string;
    method: SupplierPaymentMethod;
    paidAt: string;
    availableAdvancePaisa: string;
    availableAdvanceDisplay: string;
  }>;
  availableReturnCredits: Array<{
    purchaseReturnId: string;
    returnNo: string;
    originalPurchaseInvoiceId: string;
    returnedAt: string;
    availableCreditPaisa: string;
    availableCreditDisplay: string;
  }>;
  recentInvoices: Array<{
    id: string;
    invoiceNo: string | null;
    supplierInvoiceNo: string | null;
    invoiceDate: string;
    status: PurchaseInvoiceStatus;
    grandTotalPaisa: string;
    remainingDuePaisa?: string;
    createdAt: string;
  }>;
}

export interface SupplierPayablesSummary {
  totalSuppliers: number;
  activeSupplierCount: number;
  suppliersWithPayableCount: number;
  totalInvoiceDuePaisa: string;
  totalInvoiceDueDisplay: string;
  totalAvailableAdvancePaisa: string;
  totalAvailableAdvanceDisplay: string;
  totalAvailableReturnCreditPaisa: string;
  totalAvailableReturnCreditDisplay: string;
  totalNetPayablePaisa: string;
  totalNetPayableDisplay: string;
}

export interface SupplierPaymentRecord {
  id: string;
  paymentNo: string;
  supplierId: string;
  supplierCode: string | null;
  supplierName: string | null;
  type: 'INVOICE_PAYMENT' | 'ADVANCE';
  method: SupplierPaymentMethod;
  amountPaisa: string;
  amountDisplay: string;
  unallocatedPaisa: string;
  unallocatedDisplay: string;
  availableAdvancePaisa?: string;
  availableAdvanceDisplay?: string;
  maxReversiblePaisa?: string;
  maxReversibleDisplay?: string;
  referenceNo: string | null;
  notes: string | null;
  paidAt: string;
  actorId: string;
  actorName: string;
  allocations: Array<{
    id: string;
    purchaseInvoiceId: string;
    invoiceNo: string;
    allocatedPaisa: string;
    allocatedDisplay: string;
    reversedPaisa: string;
    reversedDisplay: string;
    remainingAllocatedPaisa: string;
    remainingAllocatedDisplay: string;
    createdAt: string;
  }>;
  reversals: Array<{
    id: string;
    reversalNo: string;
    reversalAmountPaisa: string;
    reversalAmountDisplay: string;
    unallocatedReversedPaisa: string;
    unallocatedReversedDisplay: string;
    reason: string;
    reversedAt: string;
    actorId: string;
    actorName: string;
  }>;
  createdAt: string;
}

export interface SupplierPaymentPage {
  items: SupplierPaymentRecord[];
  nextCursor: { paidAt: string; id: string } | null;
}

export interface SupplierLedgerStatement {
  supplier: {
    id: string;
    supplierCode: string | null;
    name: string;
    phone: string | null;
  };
  openingBalancePaisa: string;
  openingBalanceDisplay: string;
  closingBalancePaisa: string;
  closingBalanceDisplay: string;
  currentSummary: {
    totalInvoiceDuePaisa: string;
    totalInvoiceDueDisplay: string;
    availableAdvancePaisa: string;
    availableAdvanceDisplay: string;
    availableReturnCreditPaisa: string;
    availableReturnCreditDisplay: string;
    netPayablePaisa: string;
    netPayableDisplay: string;
  };
  items: Array<{
    id: string;
    supplierId: string;
    entryType: SupplierLedgerEntryType;
    referenceType: string;
    referenceId: string;
    debitPaisa: string;
    debitDisplay: string;
    creditPaisa: string;
    creditDisplay: string;
    runningPayablePaisa: string;
    runningPayableDisplay: string;
    description: string;
    occurredAt: string;
    actorId: string;
    actorName: string;
  }>;
  nextCursor: { occurredAt: string; id: string } | null;
}

export interface PurchaseReturnContext {
  purchaseInvoiceId: string;
  invoiceNo: string;
  supplierId: string;
  supplierCode: string | null;
  supplierName: string;
  supplierIsActive: boolean;
  grandTotalPaisa: string;
  grandTotalDisplay: string;
  remainingDuePaisa: string;
  remainingDueDisplay: string;
  items: Array<{
    purchaseInvoiceItemId: string;
    variantId: string;
    sku: string;
    designName: string;
    sizeName: string;
    colorName: string;
    purchasedQuantity: number;
    alreadyReturnedQty: number;
    eligibleReturnableQty: number;
    unitCostPaisa: string;
    unitCostDisplay: string;
    batches: Array<{
      stockBatchId: string;
      allocatedQuantity: number;
      batchRemainingQty: number;
      batchReturnedQty: number;
      eligibleReturnableQty: number;
      unitCostPaisa: string;
      unitCostDisplay: string;
    }>;
  }>;
}

export interface PurchaseReturnRecord {
  id: string;
  returnNo: string;
  originalPurchaseInvoiceId: string;
  originalInvoiceNo: string;
  supplierId: string;
  supplierCode: string | null;
  supplierName: string | null;
  status: string;
  totalReturnValuePaisa: string;
  totalReturnValueDisplay: string;
  supplierCreditPaisa: string;
  supplierCreditDisplay: string;
  cashRefundPaisa: string;
  cashRefundDisplay: string;
  availableCreditPaisa: string;
  availableCreditDisplay: string;
  reason: string;
  notes: string | null;
  returnedAt: string;
  actorId: string;
  actorName: string;
  items: Array<{
    id: string;
    originalPurchaseItemId: string;
    variantId: string;
    sku: string | null;
    designName: string | null;
    sizeName: string | null;
    colorName: string | null;
    quantity: number;
    unitCostPaisa: string;
    unitCostDisplay: string;
    lineReturnValuePaisa: string;
    lineReturnValueDisplay: string;
    batchMovements: Array<{
      id: string;
      stockBatchId: string;
      stockMovementId: string;
      quantity: number;
      unitCostPaisa: string;
      totalCostPaisa: string;
    }>;
  }>;
  settlements: Array<{
    id: string;
    direction: string;
    method: string;
    amountPaisa: string;
    amountDisplay: string;
    referenceNo: string | null;
    settledAt: string;
  }>;
  creditAllocations: Array<{
    id: string;
    targetPurchaseInvoiceId: string;
    targetInvoiceNo: string;
    allocatedPaisa: string;
    allocatedDisplay: string;
    reversedPaisa: string;
    remainingAllocatedPaisa: string;
    allocatedAt: string;
  }>;
  createdAt: string;
}

export interface PurchaseReturnPage {
  items: PurchaseReturnRecord[];
  nextCursor: { returnedAt: string; id: string } | null;
}

export interface SupplierPage {
  items: SupplierItem[];
  nextCursor: { name: string; id: string } | null;
}

export type PurchaseInvoiceStatus = 'DRAFT' | 'CONFIRMED' | 'VOIDED';

export interface PurchaseLineInput {
  variantId: string;
  quantity: number;
  unitCostPkr: string;
  discountPkr?: string;
}

export interface PurchaseDraftPayload {
  supplierId: string;
  supplierInvoiceNo?: string | null;
  invoiceDate?: string;
  invoiceDiscountPkr?: string;
  notes?: string | null;
  items: PurchaseLineInput[];
}

export interface PurchaseInvoiceLineRecord {
  id: string;
  variantId: string;
  sku: string | null;
  designName: string | null;
  designCode: string | null;
  sizeName: string | null;
  colorName: string | null;
  sortOrder: number;
  quantity: number;
  unitCostPaisa: string;
  unitCostDisplay: string;
  discountPaisa: string;
  discountDisplay: string;
  lineTotalPaisa: string;
  lineTotalDisplay: string;
  batchAllocations: Array<{
    id: string;
    stockBatchId: string;
    allocatedQuantity: number;
    allocatedCostPaisa: string;
    allocatedCostDisplay: string;
    remainingQty: number | null;
    receivedQty: number | null;
  }>;
}

export interface PurchaseInvoiceItemRecord {
  id: string;
  invoiceNo: string | null;
  supplierId: string;
  supplierName: string | null;
  supplierInvoiceNo: string | null;
  invoiceDate: string;
  status: PurchaseInvoiceStatus;
  subtotalPaisa: string;
  subtotalDisplay: string;
  itemDiscountTotalPaisa: string;
  itemDiscountTotalDisplay: string;
  invoiceDiscountPaisa: string;
  invoiceDiscountDisplay: string;
  grandTotalPaisa: string;
  grandTotalDisplay: string;
  paidPaisa: string;
  paymentStatus: string;
  notes: string | null;
  voidReason: string | null;
  confirmedAt: string | null;
  voidedAt: string | null;
  actorId: string;
  actorName: string;
  itemCount: number;
  items?: PurchaseInvoiceLineRecord[];
  createdAt: string;
  updatedAt: string;
}

export interface PurchaseInvoicePage {
  items: PurchaseInvoiceItemRecord[];
  nextCursor: AuditCursor | null;
}

export interface PosBarcodeLookupResult extends BarcodeLookupResult {
  availableQty: number;
}

export interface SaleItemRecord {
  id: string;
  variantId: string;
  sortOrder: number;
  skuSnapshot: string;
  productNameSnapshot: string;
  sizeSnapshot: string;
  colorSnapshot: string;
  quantity: number;
  unitPricePaisa: string;
  unitPriceDisplay: string;
  discountPaisa: string;
  discountDisplay: string;
  lineTotalPaisa: string;
  lineTotalDisplay: string;
  allocatedInvoiceDiscountPaisa: string;
  finalLineNetPaisa: string;
  finalLineNetDisplay: string;
  knownCogsPaisa: string;
  unknownCostUnits: number;
  costSlices: Array<{
    id: string;
    batchId: string;
    movementId: string;
    quantity: number;
    costStatus: CostStatus;
    unitCostPaisa: string | null;
  }>;
}

export interface SalePaymentRecord {
  id: string;
  method: 'CASH';
  status: 'PAID';
  amountDuePaisa: string;
  amountDueDisplay: string;
  amountReceivedPaisa: string;
  amountReceivedDisplay: string;
  changeReturnedPaisa: string;
  changeReturnedDisplay: string;
  paidAt: string;
}

export interface SaleRecord {
  id: string;
  invoiceNo: string;
  clientRequestId: string | null;
  customerId: string | null;
  customerCode: string | null;
  customerName: string | null;
  status: 'COMPLETED';
  subtotalPaisa: string;
  subtotalDisplay: string;
  itemDiscountTotalPaisa: string;
  itemDiscountTotalDisplay: string;
  invoiceDiscountPaisa: string;
  invoiceDiscountDisplay: string;
  grandTotalPaisa: string;
  grandTotalDisplay: string;
  creditAmountPaisa: string;
  creditAmountDisplay: string;
  advanceAppliedPaisa: string;
  advanceAppliedDisplay: string;
  initialRemainingDuePaisa: string;
  initialRemainingDueDisplay: string;
  knownCogsPaisa: string;
  knownCogsDisplay: string;
  unknownCostUnits: number;
  notes: string | null;
  soldAt: string;
  actorId: string;
  actorName: string;
  items: SaleItemRecord[];
  payments: SalePaymentRecord[];
  createdAt: string;
}

export interface SalePage {
  items: SaleRecord[];
  nextCursor: AuditCursor | null;
}

export interface PrintReceiptResult {
  status: 'PRINTED' | 'CANCELLED';
  invoiceNo: string;
  paperWidthMm: 58 | 80;
  isReprint: boolean;
  reason?: string;
}

export type ReturnType = 'RETURN' | 'EXCHANGE';
export type ReturnCondition = 'SALEABLE' | 'DAMAGED' | 'DEFECTIVE';
export type ReturnSettlementType =
  | 'CASH_REFUND'
  | 'CUSTOMER_CREDIT'
  | 'MIXED_CREDIT_AND_CASH_REFUND'
  | 'CASH_ADDITIONAL_PAYMENT'
  | 'EVEN_EXCHANGE'
  | 'NO_CASH_MOVEMENT';
export type RefundSettlementMode =
  | 'CASH_REFUND'
  | 'CUSTOMER_CREDIT'
  | 'MIXED'
  | 'AUTO_CREDIT_THEN_CASH';
export type ReturnCreditAllocationMode =
  | 'SOURCE_THEN_FIFO'
  | 'SOURCE_ONLY'
  | 'MANUAL'
  | 'UNALLOCATED';
export type DamagedStockStatus = 'QUARANTINED' | 'WRITTEN_OFF' | 'RETURNED_TO_SUPPLIER';

export interface SaleReturnContextItem {
  saleItemId: string;
  variantId: string;
  skuSnapshot: string;
  productNameSnapshot: string;
  sizeSnapshot: string;
  colorSnapshot: string;
  soldQuantity: number;
  alreadyReturnedQuantity: number;
  remainingReturnableQuantity: number;
  unitPricePaisa: string;
  unitPriceDisplay: string;
  finalLineNetPaisa: string;
  finalLineNetDisplay: string;
  alreadyRefundedPaisa: string;
  remainingRefundablePaisa: string;
  remainingRefundableDisplay: string;
}

export interface SaleReturnContext {
  saleId: string;
  invoiceNo: string;
  customer: {
    customerId: string;
    customerCode: string;
    customerName: string;
    totalInvoiceDuePaisa: string;
    totalInvoiceDueDisplay: string;
  } | null;
  soldAt: string;
  grandTotalPaisa: string;
  grandTotalDisplay: string;
  items: SaleReturnContextItem[];
  priorReturns: Array<{
    id: string;
    returnNo: string;
    type: ReturnType;
    settlementType: ReturnSettlementType;
    totalReturnValueDisplay: string;
    totalReplacementValueDisplay: string;
    processedAt: string;
  }>;
}

export interface DamagedStockTransitionRecord {
  id: string;
  fromStatus: DamagedStockStatus | null;
  toStatus: DamagedStockStatus;
  reason: string;
  actorId: string;
  actorName: string;
  transitionedAt: string;
}

export interface DamagedStockRecordItem {
  id: string;
  salesReturnItemId: string;
  variantId: string;
  condition: 'DAMAGED' | 'DEFECTIVE';
  quantity: number;
  knownCostPaisa: string;
  knownCostDisplay: string;
  unknownCostUnits: number;
  status: DamagedStockStatus;
  notes: string | null;
  actorId: string;
  actorName: string;
  createdAt: string;
  updatedAt: string;
  variant?: {
    id: string;
    sku: string;
    sizeName: string;
    colorName: string;
    designName: string;
  };
  returnNo?: string;
  salesReturnId?: string;
  transitions: DamagedStockTransitionRecord[];
}

export interface DamagedStockPage {
  items: DamagedStockRecordItem[];
  nextCursor: AuditCursor | null;
}

export interface SalesReturnRecord {
  id: string;
  returnNo: string;
  clientRequestId: string | null;
  originalSaleId: string;
  originalInvoiceNo: string;
  originalSoldAt: string | null;
  type: ReturnType;
  status: 'COMPLETED';
  totalReturnValuePaisa: string;
  totalReturnValueDisplay: string;
  totalReplacementValuePaisa: string;
  totalReplacementValueDisplay: string;
  netDifferencePaisa: string;
  netDifferenceDisplay: string;
  settlementType: ReturnSettlementType;
  customerId: string | null;
  customerCode: string | null;
  customerName: string | null;
  cashRefundPaisa: string;
  cashRefundDisplay: string;
  customerCreditPaisa: string;
  customerCreditDisplay: string;
  cashReceivedPaisa: string;
  cashReceivedDisplay: string;
  changeReturnedPaisa: string;
  changeReturnedDisplay: string;
  knownReturnedCogsPaisa: string;
  knownReturnedCogsDisplay: string;
  unknownReturnedCostUnits: number;
  knownReplacementCogsPaisa: string;
  knownReplacementCogsDisplay: string;
  unknownReplacementCostUnits: number;
  reason: string;
  notes: string | null;
  processedAt: string;
  actorId: string;
  actorName: string;
  createdAt: string;
  items: Array<{
    id: string;
    originalSaleItemId: string;
    variantId: string;
    skuSnapshot: string;
    productNameSnapshot: string;
    sizeSnapshot: string;
    colorSnapshot: string;
    quantity: number;
    condition: ReturnCondition;
    refundAmountPaisa: string;
    refundAmountDisplay: string;
    knownCostRestoredPaisa: string;
    knownCostRestoredDisplay: string;
    unknownCostRestoredUnits: number;
    damagedStockRecord: DamagedStockRecordItem | null;
  }>;
  exchangeItems: Array<{
    id: string;
    variantId: string;
    sortOrder: number;
    skuSnapshot: string;
    productNameSnapshot: string;
    sizeSnapshot: string;
    colorSnapshot: string;
    quantity: number;
    unitPricePaisa: string;
    unitPriceDisplay: string;
    discountPaisa: string;
    discountDisplay: string;
    lineTotalPaisa: string;
    lineTotalDisplay: string;
  }>;
  settlements?: Array<{
    id: string;
    direction: 'OUTBOUND_REFUND' | 'ACCOUNT_CREDIT' | 'INBOUND_PAYMENT' | 'NONE';
    method: 'CASH' | 'CUSTOMER_CREDIT' | 'NONE';
    settlementAmountPaisa: string;
    settlementAmountDisplay: string;
    cashTenderedPaisa: string;
    cashTenderedDisplay: string;
    changeReturnedPaisa: string;
    changeReturnedDisplay: string;
    settledAt: string;
    actorId: string;
    actorName: string;
  }>;
  creditAllocations?: Array<{
    id: string;
    sourceSaleId: string;
    targetSaleId: string;
    targetInvoiceNo: string;
    allocatedPaisa: string;
    allocatedDisplay: string;
  }>;
  settlement: {
    id: string;
    direction: 'OUTBOUND_REFUND' | 'ACCOUNT_CREDIT' | 'INBOUND_PAYMENT' | 'NONE';
    method: 'CASH' | 'CUSTOMER_CREDIT' | 'NONE';
    settlementAmountPaisa: string;
    settlementAmountDisplay: string;
    cashTenderedPaisa: string;
    cashTenderedDisplay: string;
    changeReturnedPaisa: string;
    changeReturnedDisplay: string;
    settledAt: string;
    actorId: string;
    actorName: string;
  } | null;
}

export interface CustomerItem {
  id: string;
  customerCode: string;
  name: string;
  phone: string | null;
  email: string | null;
  address: string | null;
  notes: string | null;
  creditLimitPaisa: string | null;
  creditLimitDisplay: string | null;
  isActive: boolean;
  totalInvoiceDuePaisa: string;
  totalInvoiceDueDisplay: string;
  availableAdvancePaisa: string;
  availableAdvanceDisplay: string;
  netBalancePaisa: string;
  netBalanceDisplay: string;
  createdAt: string;
  updatedAt: string;
}

export interface CustomerPage {
  items: CustomerItem[];
  nextCursor: { name: string; id: string } | null;
}

export interface CustomerDetail extends CustomerItem {
  paymentAdvanceAvailablePaisa: string;
  paymentAdvanceAvailableDisplay: string;
  returnCreditAvailablePaisa: string;
  returnCreditAvailableDisplay: string;
  unpaidInvoices: Array<{
    saleId: string;
    invoiceNo: string;
    soldAt: string;
    grandTotalPaisa: string;
    grandTotalDisplay: string;
    creditAmountPaisa: string;
    creditAmountDisplay: string;
    remainingDuePaisa: string;
    remainingDueDisplay: string;
  }>;
  availablePaymentAdvances: Array<{
    paymentId: string;
    receiptNo: string;
    receivedAt: string;
    availableAdvancePaisa: string;
    availableAdvanceDisplay: string;
  }>;
  availableReturnCredits: Array<{
    salesReturnId: string;
    returnNo: string;
    originalSaleId: string;
    processedAt: string;
    availableCreditPaisa: string;
    availableCreditDisplay: string;
  }>;
}

export interface CustomerReceivablesSummary {
  totalCustomers: number;
  customersWithPendingDebt: number;
  totalReceivablePaisa: string;
  totalReceivableDisplay: string;
  totalAdvanceLiabilityPaisa: string;
  totalAdvanceLiabilityDisplay: string;
}

export interface CustomerPaymentRecord {
  id: string;
  receiptNo: string;
  clientRequestId: string | null;
  customerId: string;
  customerName: string;
  customerCode: string;
  type: 'PAYMENT' | 'ADVANCE_DEPOSIT';
  method: 'CASH';
  amountPaisa: string;
  amountDisplay: string;
  cashTenderedPaisa: string;
  cashTenderedDisplay: string;
  changeReturnedPaisa: string;
  changeReturnedDisplay: string;
  unallocatedPaisa: string;
  unallocatedDisplay: string;
  referenceNo: string | null;
  notes: string | null;
  receivedAt: string;
  actorId: string;
  actorName: string;
  allocations: Array<{
    id: string;
    saleId: string;
    invoiceNo: string;
    allocatedPaisa: string;
    allocatedDisplay: string;
  }>;
  reversals: Array<{
    id: string;
    reversalNo: string;
    reversalAmountPaisa: string;
    reversalAmountDisplay: string;
    unallocatedReversedPaisa: string;
    reason: string;
    reversedAt: string;
    actorName: string;
  }>;
}

export interface CustomerPaymentPage {
  items: CustomerPaymentRecord[];
  nextCursor: { receivedAt: string; id: string } | null;
}

export interface CustomerLedgerEntryRecord {
  id: string;
  entryType:
    | 'OPENING_BALANCE'
    | 'CREDIT_SALE'
    | 'POS_PAYMENT'
    | 'CUSTOMER_PAYMENT'
    | 'PAYMENT_REVERSAL'
    | 'RETURN_CREDIT'
    | 'ADVANCE_REFUND';
  referenceType: string;
  referenceId: string;
  debitPaisa: string;
  debitDisplay: string;
  creditPaisa: string;
  creditDisplay: string;
  runningBalancePaisa: string;
  runningBalanceDisplay: string;
  balanceDirection: 'DR' | 'CR' | 'NIL';
  description: string;
  occurredAt: string;
  actorName: string;
}

export interface CustomerLedgerStatement {
  customer: {
    id: string;
    customerCode: string;
    name: string;
    phone: string | null;
  };
  openingBalancePaisa: string;
  openingBalanceDisplay: string;
  totalDebitsPaisa: string;
  totalDebitsDisplay: string;
  totalCreditsPaisa: string;
  totalCreditsDisplay: string;
  closingBalancePaisa: string;
  closingBalanceDisplay: string;
  items: CustomerLedgerEntryRecord[];
  nextCursor: { occurredAt: string; id: string } | null;
}

export interface SalesReturnPage {
  items: SalesReturnRecord[];
  nextCursor: { processedAt: string; id: string } | null;
}

export interface ProductVariantPage {
  items: ProductVariantItem[];
  nextCursor: AuditCursor | null;
}

export interface BulkCreateVariantsResult {
  createdCount: number;
  skippedCount: number;
  failedCount: number;
  createdVariants: ProductVariantItem[];
}

export interface PoshakBridge {
  appName: string;
  platform: string;
  auth: {
    getStatus: () => Promise<IpcResult<AuthStatus>>;
    setupOwner: (payload: {
      email: string;
      password: string;
      confirmPassword: string;
    }) => Promise<IpcResult<{ email: string }>>;
    login: (payload: { email: string; password: string }) => Promise<IpcResult<{ email: string }>>;
    logout: () => Promise<IpcResult<{ loggedOut: boolean }>>;
    changePassword: (payload: {
      currentPassword: string;
      newPassword: string;
      confirmPassword: string;
    }) => Promise<IpcResult<{ requireFreshLogin: boolean }>>;
  };
  system: {
    getInfo: () => Promise<IpcResult<SystemInfo>>;
    healthCheck: () => Promise<IpcResult<SystemHealth>>;
  };
  settings: {
    list: () => Promise<IpcResult<AppSettingItem[]>>;
    update: (
      updates: Array<{ key: string; value: string }>,
    ) => Promise<IpcResult<{ updatedKeys: string[] }>>;
  };
  audit: {
    list: (query?: {
      limit?: number;
      cursor?: AuditCursor | null;
      action?: string;
      entityType?: string;
    }) => Promise<IpcResult<AuditLogPage>>;
  };
  catalog: {
    listCategories: (query?: { includeInactive?: boolean }) => Promise<IpcResult<ProductCategoryItem[]>>;
    createCategory: (payload: {
      name: string;
      code: string;
      sortOrder?: number;
    }) => Promise<IpcResult<ProductCategoryItem>>;
    updateCategory: (payload: {
      id: string;
      name?: string;
      code?: string;
      sortOrder?: number;
      isActive?: boolean;
    }) => Promise<IpcResult<ProductCategoryItem>>;
    listSizes: (query?: { includeInactive?: boolean }) => Promise<IpcResult<SizeOptionItem[]>>;
    createSize: (payload: {
      name: string;
      code: string;
      sortOrder?: number;
    }) => Promise<IpcResult<SizeOptionItem>>;
    updateSize: (payload: {
      id: string;
      name?: string;
      code?: string;
      sortOrder?: number;
      isActive?: boolean;
    }) => Promise<IpcResult<SizeOptionItem>>;
    listColors: (query?: { includeInactive?: boolean }) => Promise<IpcResult<ColorOptionItem[]>>;
    createColor: (payload: {
      name: string;
      code: string;
      hexCode?: string | null;
    }) => Promise<IpcResult<ColorOptionItem>>;
    updateColor: (payload: {
      id: string;
      name?: string;
      code?: string;
      hexCode?: string | null;
      isActive?: boolean;
    }) => Promise<IpcResult<ColorOptionItem>>;
  };
  designs: {
    list: (query?: {
      limit?: number;
      cursor?: AuditCursor | null;
      search?: string;
      categoryId?: string;
      includeInactive?: boolean;
    }) => Promise<IpcResult<ProductDesignPage>>;
    create: (payload: {
      designCode: string;
      name: string;
      categoryId: string;
      brand?: string | null;
      fabric?: string | null;
      season?: string | null;
      description?: string | null;
      imageBase64?: string | null;
    }) => Promise<IpcResult<ProductDesignItem>>;
    update: (payload: {
      id: string;
      designCode?: string;
      name?: string;
      categoryId?: string;
      brand?: string | null;
      fabric?: string | null;
      season?: string | null;
      description?: string | null;
      imageBase64?: string | null;
      removeImage?: boolean;
      isActive?: boolean;
    }) => Promise<IpcResult<ProductDesignItem>>;
    getImage: (filename: string) => Promise<IpcResult<string | null>>;
  };
  variants: {
    list: (query?: {
      limit?: number;
      cursor?: AuditCursor | null;
      search?: string;
      designId?: string;
      sizeId?: string;
      colorId?: string;
      includeInactive?: boolean;
    }) => Promise<IpcResult<ProductVariantPage>>;
    create: (payload: {
      designId: string;
      sizeId: string;
      colorId: string;
      sellingPricePkr: string;
    }) => Promise<IpcResult<ProductVariantItem>>;
    bulkCreate: (payload: {
      designId: string;
      sizeIds: string[];
      colorIds: string[];
      sellingPricePkr: string;
    }) => Promise<IpcResult<BulkCreateVariantsResult>>;
    update: (payload: {
      id: string;
      sellingPricePkr?: string;
      isActive?: boolean;
    }) => Promise<IpcResult<ProductVariantItem>>;
  };
  barcodes: {
    list: (query: { variantId: string; includeInactive?: boolean }) => Promise<IpcResult<BarcodeItem[]>>;
    generateInternal: (payload: {
      variantId: string;
      makePrimary?: boolean;
      reason?: string;
    }) => Promise<IpcResult<BarcodeItem>>;
    mapSupplier: (payload: {
      variantId: string;
      code: string;
      symbology: SupplierBarcodeSymbology;
      makePrimary?: boolean;
      reason?: string;
    }) => Promise<IpcResult<BarcodeItem>>;
    setPrimary: (payload: { barcodeId: string; reason?: string }) => Promise<IpcResult<BarcodeItem>>;
    replace: (payload: {
      barcodeId: string;
      mode: 'INTERNAL' | 'SUPPLIER';
      code?: string;
      symbology?: SupplierBarcodeSymbology;
      reason: string;
    }) => Promise<IpcResult<{ deactivated: BarcodeItem; replacement: BarcodeItem }>>;
    deactivate: (payload: {
      barcodeId: string;
      reason: string;
    }) => Promise<IpcResult<{ deactivated: BarcodeItem; promotedPrimary: BarcodeItem | null }>>;
    lookup: (payload: { code: string }) => Promise<IpcResult<BarcodeLookupResult>>;
  };
  labels: {
    listPrinters: () => Promise<IpcResult<PrinterInfo[]>>;
    print: (payload: {
      widthMm: number;
      heightMm: number;
      showPrice: boolean;
      printerName?: string;
      items: PrintLabelItemPayload[];
    }) => Promise<IpcResult<PrintLabelsResult>>;
  };
  inventory: {
    list: (query?: {
      limit?: number;
      cursor?: AuditCursor | null;
      search?: string;
      designId?: string;
      sizeId?: string;
      colorId?: string;
      stockFilter?: 'all' | 'in_stock' | 'low_stock' | 'out_of_stock';
      includeInactive?: boolean;
    }) => Promise<IpcResult<InventoryPage>>;
    listBatches: (query: { variantId: string }) => Promise<IpcResult<VariantBatchesResult>>;
    listMovements: (query?: {
      limit?: number;
      cursor?: AuditCursor | null;
      variantId?: string;
      movementType?: StockMovementType;
    }) => Promise<IpcResult<StockMovementsPage>>;
    receive: (payload: {
      variantId: string;
      quantity: number;
      costUnknown?: boolean;
      costPerUnitPkr?: string | null;
      sourceRef?: string;
      notes?: string;
    }) => Promise<IpcResult<{ batch: StockBatchItem; movement: StockMovementItem }>>;
    adjust: (payload: {
      variantId: string;
      direction: 'IN' | 'OUT';
      quantity: number;
      costUnknown?: boolean;
      costPerUnitPkr?: string | null;
      reason: string;
    }) => Promise<IpcResult<unknown>>;
    updateThreshold: (payload: {
      variantId: string;
      lowStockThreshold: number | null;
    }) => Promise<IpcResult<{ id: string; sku: string; lowStockThreshold: number | null }>>;
    verifyIntegrity: (query?: { variantId?: string }) => Promise<IpcResult<StockIntegrityReport>>;
    getOpeningStatus: () => Promise<IpcResult<OpeningStockStatus>>;
    previewOpeningImport: (payload: {
      fileName: string;
      fileBase64: string;
    }) => Promise<IpcResult<OpeningStockPreviewResult>>;
    commitOpeningImport: (payload: {
      fileName: string;
      fileBase64: string;
      confirmExceptionalSecondImport?: boolean;
      confirmDuplicateVariantSupplement?: boolean;
      reason?: string;
    }) => Promise<IpcResult<OpeningStockCommitResult>>;
  };
  suppliers: {
    list: (query?: {
      limit?: number;
      cursor?: { name: string; id: string } | null;
      search?: string;
      includeInactive?: boolean;
      onlyWithPendingBalance?: boolean;
    }) => Promise<IpcResult<SupplierPage>>;
    get: (query: { id: string }) => Promise<IpcResult<SupplierDetail>>;
    summary: () => Promise<IpcResult<SupplierPayablesSummary>>;
    verifyReconciliation: (query: { supplierId: string }) => Promise<
      IpcResult<{
        supplierId: string;
        isReconciled: boolean;
        totalInvoiceDuePaisa: string;
        totalAvailableAdvancePaisa: string;
        totalAvailableReturnCreditPaisa: string;
        computedNetPayablePaisa: string;
        ledgerPayableBalancePaisa: string;
        lastRunningPayablePaisa: string;
        ledgerEntryCount: number;
      }>
    >;
    create: (payload: {
      name: string;
      phone?: string | null;
      email?: string | null;
      address?: string | null;
      notes?: string | null;
    }) => Promise<IpcResult<SupplierItem>>;
    update: (payload: {
      id: string;
      name?: string;
      phone?: string | null;
      email?: string | null;
      address?: string | null;
      notes?: string | null;
      isActive?: boolean;
    }) => Promise<IpcResult<SupplierItem>>;
    archive: (payload: { id: string }) => Promise<IpcResult<SupplierItem>>;
    restore: (payload: { id: string }) => Promise<IpcResult<SupplierItem>>;
    recordPayment: (payload: {
      clientRequestId?: string;
      supplierId: string;
      type?: 'INVOICE_PAYMENT' | 'ADVANCE';
      method?: SupplierPaymentMethod;
      amountPkr: string;
      allocationMode?: 'AUTO_FIFO' | 'MANUAL' | 'UNALLOCATED_ADVANCE';
      allocations?: Array<{ purchaseInvoiceId: string; amountPkr: string }>;
      referenceNo?: string | null;
      notes?: string | null;
      paidAt?: string;
    }) => Promise<IpcResult<{ payment: SupplierPaymentRecord; idempotentReplay: boolean }>>;
    reversePayment: (payload: {
      clientRequestId?: string;
      paymentId: string;
      reason: string;
      allocationReversals?: Array<{ allocationId: string; amountPkr: string }>;
      unallocatedReversePkr?: string;
      fullReversal?: boolean;
    }) => Promise<
      IpcResult<{
        reversal: {
          id: string;
          reversalNo: string;
          originalPaymentId: string;
          supplierId: string;
          reversalAmountPaisa: string;
          reversalAmountDisplay: string;
          unallocatedReversedPaisa: string;
          reason: string;
          reversedAt: string;
        };
        idempotentReplay: boolean;
      }>
    >;
    applyAdvance: (payload: {
      clientRequestId?: string;
      supplierId: string;
      sourcePaymentId: string;
      targetPurchaseInvoiceId: string;
      amountPkr: string;
    }) => Promise<
      IpcResult<{
        application: {
          id: string;
          supplierId: string;
          sourcePaymentId: string;
          targetPurchaseInvoiceId: string;
          appliedPaisa: string;
          appliedDisplay: string;
          appliedAt: string;
        };
        idempotentReplay: boolean;
      }>
    >;
    reverseAdvanceApplication: (payload: {
      clientRequestId?: string;
      applicationId: string;
      amountPkr?: string;
      reason: string;
    }) => Promise<
      IpcResult<{
        reversal: {
          id: string;
          originalApplicationId: string;
          supplierId: string;
          reversedPaisa: string;
          reversedDisplay: string;
          reason: string;
          reversedAt: string;
        };
        idempotentReplay: boolean;
      }>
    >;
    allocateReturnCredit: (payload: {
      clientRequestId?: string;
      supplierId: string;
      purchaseReturnId: string;
      targetPurchaseInvoiceId: string;
      amountPkr: string;
    }) => Promise<
      IpcResult<{
        allocation: {
          id: string;
          purchaseReturnId: string;
          sourcePurchaseInvoiceId: string;
          targetPurchaseInvoiceId: string;
          supplierId: string;
          allocatedPaisa: string;
          allocatedDisplay: string;
          allocatedAt: string;
        };
        idempotentReplay: boolean;
      }>
    >;
    reverseReturnCreditAllocation: (payload: {
      clientRequestId?: string;
      allocationId: string;
      amountPkr?: string;
      reason: string;
    }) => Promise<
      IpcResult<{
        reversal: {
          id: string;
          originalAllocationId: string;
          purchaseReturnId: string;
          supplierId: string;
          reversedPaisa: string;
          reversedDisplay: string;
          reason: string;
          reversedAt: string;
        };
        idempotentReplay: boolean;
      }>
    >;
    refundAdvance: (payload: {
      clientRequestId?: string;
      supplierId: string;
      sourceType: 'PAYMENT' | 'RETURN_CREDIT';
      sourcePaymentId?: string | null;
      sourceReturnId?: string | null;
      amountPkr: string;
      method?: SupplierPaymentMethod;
      referenceNo?: string | null;
      reason: string;
    }) => Promise<
      IpcResult<{
        refund: {
          id: string;
          refundNo: string;
          supplierId: string;
          sourceType: 'PAYMENT' | 'RETURN_CREDIT';
          sourcePaymentId: string | null;
          sourceReturnId: string | null;
          amountPaisa: string;
          amountDisplay: string;
          method: SupplierPaymentMethod;
          referenceNo: string | null;
          reason: string;
          refundedAt: string;
        };
        idempotentReplay: boolean;
      }>
    >;
    listPayments: (query?: {
      supplierId?: string;
      limit?: number;
      cursor?: { paidAt: string; id: string } | null;
    }) => Promise<IpcResult<SupplierPaymentPage>>;
    getPayment: (query: { id: string }) => Promise<IpcResult<SupplierPaymentRecord>>;
    ledger: (query: {
      supplierId: string;
      fromDate?: string;
      toDate?: string;
      entryType?: SupplierLedgerEntryType;
      limit?: number;
      cursor?: { occurredAt: string; id: string } | null;
    }) => Promise<IpcResult<SupplierLedgerStatement>>;
    printPaymentReceipt: (payload: {
      paymentId: string;
      isReprint?: boolean;
      paperWidthMm?: 58 | 80;
      printerName?: string;
    }) => Promise<IpcResult<PrintReceiptResult>>;
    printStatement: (payload: {
      supplierId: string;
      fromDate?: string;
      toDate?: string;
      printerName?: string;
    }) => Promise<IpcResult<PrintReceiptResult>>;
  };
  purchaseReturns: {
    getContext: (query: { purchaseInvoiceId: string }) => Promise<IpcResult<PurchaseReturnContext>>;
    create: (payload: {
      clientRequestId?: string;
      originalPurchaseInvoiceId: string;
      reason: string;
      notes?: string | null;
      items: Array<{ originalPurchaseItemId: string; quantity: number; batchId?: string }>;
      cashRefundPkr?: string;
      cashRefundMethod?: SupplierPaymentMethod;
      cashRefundReferenceNo?: string | null;
      autoAllocateToOriginalInvoice?: boolean;
      creditAllocations?: Array<{ targetPurchaseInvoiceId: string; amountPkr: string }>;
    }) => Promise<IpcResult<{ purchaseReturn: PurchaseReturnRecord; idempotentReplay: boolean }>>;
    list: (query?: {
      supplierId?: string;
      purchaseInvoiceId?: string;
      limit?: number;
      cursor?: { returnedAt: string; id: string } | null;
    }) => Promise<IpcResult<PurchaseReturnPage>>;
    get: (query: { id: string }) => Promise<IpcResult<PurchaseReturnRecord>>;
  };
  purchases: {
    list: (query?: {
      limit?: number;
      cursor?: AuditCursor | null;
      status?: PurchaseInvoiceStatus;
      supplierId?: string;
      search?: string;
    }) => Promise<IpcResult<PurchaseInvoicePage>>;
    get: (query: { id: string }) => Promise<IpcResult<PurchaseInvoiceItemRecord>>;
    createDraft: (payload: PurchaseDraftPayload) => Promise<IpcResult<PurchaseInvoiceItemRecord>>;
    updateDraft: (
      payload: PurchaseDraftPayload & { id: string },
    ) => Promise<IpcResult<PurchaseInvoiceItemRecord>>;
    deleteDraft: (payload: { id: string }) => Promise<IpcResult<{ deleted: boolean; id: string }>>;
    confirm: (payload: { id: string }) => Promise<IpcResult<PurchaseInvoiceItemRecord>>;
    void: (payload: { id: string; reason: string }) => Promise<IpcResult<PurchaseInvoiceItemRecord>>;
  };
  sales: {
    lookupBarcode: (payload: { code: string }) => Promise<IpcResult<PosBarcodeLookupResult>>;
    create: (payload: {
      clientRequestId?: string;
      customerId?: string | null;
      isCreditSale?: boolean;
      advanceAppliedPkr?: string;
      overrideCreditLimit?: boolean;
      creditLimitOverrideReason?: string;
      invoiceDiscountPkr?: string;
      amountReceivedPkr: string;
      notes?: string | null;
      items: Array<{
        variantId: string;
        quantity: number;
        discountPkr?: string;
        unitPriceOverridePkr?: string;
      }>;
    }) => Promise<IpcResult<{ sale: SaleRecord; idempotentReplay: boolean }>>;
    list: (query?: {
      limit?: number;
      cursor?: AuditCursor | null;
      search?: string;
    }) => Promise<IpcResult<SalePage>>;
    get: (query: { id: string }) => Promise<IpcResult<SaleRecord>>;
    printReceipt: (payload: {
      saleId: string;
      isReprint?: boolean;
      paperWidthMm?: 58 | 80;
      printerName?: string;
    }) => Promise<IpcResult<PrintReceiptResult>>;
  };
  returns: {
    getSaleContext: (query: {
      saleId?: string;
      invoiceNo?: string;
    }) => Promise<IpcResult<SaleReturnContext>>;
    create: (payload: {
      clientRequestId?: string;
      originalSaleId: string;
      type: ReturnType;
      reason: string;
      notes?: string | null;
      cashReceivedPkr?: string;
      refundSettlementMode?: RefundSettlementMode;
      customerCreditPkr?: string;
      creditAllocationMode?: ReturnCreditAllocationMode;
      creditAllocations?: Array<{ targetSaleId: string; amountPkr: string }>;
      returnItems: Array<{
        originalSaleItemId: string;
        quantity: number;
        condition: ReturnCondition;
      }>;
      exchangeItems?: Array<{
        variantId: string;
        quantity: number;
        discountPkr?: string;
      }>;
    }) => Promise<IpcResult<{ salesReturn: SalesReturnRecord; idempotentReplay: boolean }>>;
    list: (query?: {
      limit?: number;
      cursor?: { processedAt: string; id: string } | null;
      search?: string;
      type?: ReturnType;
      originalSaleId?: string;
    }) => Promise<IpcResult<SalesReturnPage>>;
    get: (query: { id: string }) => Promise<IpcResult<SalesReturnRecord>>;
    printReceipt: (payload: {
      salesReturnId: string;
      isReprint?: boolean;
      paperWidthMm?: 58 | 80;
      printerName?: string;
    }) => Promise<IpcResult<PrintReceiptResult>>;
  };
  damagedStock: {
    list: (query?: {
      limit?: number;
      cursor?: AuditCursor | null;
      status?: DamagedStockStatus;
      condition?: 'DAMAGED' | 'DEFECTIVE';
      search?: string;
    }) => Promise<IpcResult<DamagedStockPage>>;
    transition: (payload: {
      damagedStockRecordId: string;
      toStatus: 'WRITTEN_OFF' | 'RETURNED_TO_SUPPLIER';
      reason: string;
    }) => Promise<IpcResult<DamagedStockRecordItem>>;
  };
  customers: {
    list: (query?: {
      limit?: number;
      cursor?: { name: string; id: string } | null;
      search?: string;
      includeInactive?: boolean;
      onlyWithPendingBalance?: boolean;
    }) => Promise<IpcResult<CustomerPage>>;
    get: (query: { id: string }) => Promise<IpcResult<CustomerDetail>>;
    summary: () => Promise<IpcResult<CustomerReceivablesSummary>>;
    verifyReconciliation: (query: { id: string }) => Promise<
      IpcResult<{
        customerId: string;
        isReconciled: boolean;
        totalInvoiceDuePaisa: string;
        paymentAdvanceAvailablePaisa: string;
        returnCreditAvailablePaisa: string;
        customerTotalOutstandingPaisa: string;
        ledgerRunningBalancePaisa: string;
      }>
    >;
    create: (payload: {
      name: string;
      phone?: string | null;
      email?: string | null;
      address?: string | null;
      notes?: string | null;
      creditLimitPkr?: string | null;
    }) => Promise<IpcResult<CustomerItem>>;
    update: (payload: {
      id: string;
      name?: string;
      phone?: string | null;
      email?: string | null;
      address?: string | null;
      notes?: string | null;
      creditLimitPkr?: string | null;
      isActive?: boolean;
    }) => Promise<IpcResult<CustomerItem>>;
    archive: (payload: { id: string }) => Promise<IpcResult<CustomerItem>>;
    restore: (payload: { id: string }) => Promise<IpcResult<CustomerItem>>;
    receivePayment: (payload: {
      clientRequestId?: string;
      customerId: string;
      type?: 'PAYMENT' | 'ADVANCE_DEPOSIT';
      amountPkr: string;
      cashTenderedPkr?: string;
      allocationMode?: 'AUTO_FIFO' | 'MANUAL' | 'UNALLOCATED_ADVANCE';
      allocations?: Array<{ saleId: string; amountPkr: string }>;
      allowAdvance?: boolean;
      referenceNo?: string | null;
      notes?: string | null;
    }) => Promise<IpcResult<{ payment: CustomerPaymentRecord; idempotentReplay: boolean }>>;
    reversePayment: (payload: {
      clientRequestId?: string;
      originalPaymentId: string;
      reason: string;
      reverseAll?: boolean;
      unallocatedReversePkr?: string;
      allocationReversals?: Array<{ originalAllocationId: string; amountPkr: string }>;
    }) => Promise<IpcResult<{ reversal: { id: string; reversalNo: string; reversalAmountPaisa: string; unallocatedReversedPaisa: string }; idempotentReplay: boolean }>>;
    applyAdvance: (payload: {
      clientRequestId?: string;
      customerId: string;
      sourcePaymentId?: string;
      targetSaleId: string;
      amountPkr: string;
    }) => Promise<IpcResult<{ applications: Array<{ id: string; sourcePaymentId: string; targetSaleId: string; appliedPaisa: string }>; idempotentReplay: boolean }>>;
    reverseAdvanceApplication: (payload: {
      clientRequestId?: string;
      originalApplicationId: string;
      amountPkr: string;
      reason: string;
    }) => Promise<IpcResult<{ reversal: { id: string; reversedPaisa: string }; idempotentReplay: boolean }>>;
    allocateReturnCredit: (payload: {
      salesReturnId: string;
      targetSaleId: string;
      amountPkr: string;
    }) => Promise<IpcResult<{ id: string; salesReturnId: string; targetSaleId: string; allocatedPaisa: string }>>;
    reverseReturnCreditAllocation: (payload: {
      clientRequestId?: string;
      originalAllocationId: string;
      amountPkr: string;
      reason: string;
    }) => Promise<IpcResult<{ reversal: { id: string; reversedPaisa: string }; idempotentReplay: boolean }>>;
    refundAdvance: (payload: {
      clientRequestId?: string;
      customerId: string;
      sourceType: 'PAYMENT' | 'RETURN_CREDIT';
      sourcePaymentId?: string;
      sourceReturnId?: string;
      amountPkr: string;
      reason: string;
    }) => Promise<IpcResult<{ refund: { id: string; refundNo: string; amountPaisa: string }; idempotentReplay: boolean }>>;
    listPayments: (query?: {
      customerId?: string;
      limit?: number;
      cursor?: { receivedAt: string; id: string } | null;
    }) => Promise<IpcResult<CustomerPaymentPage>>;
    getPayment: (query: { id: string }) => Promise<IpcResult<CustomerPaymentRecord>>;
    ledger: (query: {
      customerId: string;
      fromDate?: string;
      toDate?: string;
      limit?: number;
      cursor?: { occurredAt: string; id: string } | null;
    }) => Promise<IpcResult<CustomerLedgerStatement>>;
    printPaymentReceipt: (payload: {
      paymentId: string;
      isReprint?: boolean;
      paperWidthMm?: 58 | 80;
      printerName?: string;
    }) => Promise<IpcResult<PrintReceiptResult>>;
    printStatement: (payload: {
      customerId: string;
      fromDate?: string;
      toDate?: string;
      printerName?: string;
    }) => Promise<IpcResult<PrintReceiptResult>>;
  };
  cash: {
    current: () => Promise<IpcResult<CurrentCashSessionState>>;
    open: (payload: {
      openingFloatPkr: string;
      businessDate?: string;
      openingNotes?: string | null;
    }) => Promise<IpcResult<CashSessionRecord>>;
    recordMovement: (payload: {
      clientRequestId?: string;
      direction: 'IN' | 'OUT';
      amountPkr: string;
      reason: string;
    }) => Promise<IpcResult<{ movement: CashMovementRecord; idempotentReplay: boolean }>>;
    close: (payload: {
      actualCountedPkr: string;
      closingNotes?: string | null;
    }) => Promise<IpcResult<CashSessionRecord>>;
    list: (query?: {
      limit?: number;
      cursor?: { openedAt: string; id: string } | null;
    }) => Promise<IpcResult<CashSessionPage>>;
    get: (query: { id: string }) => Promise<IpcResult<CashSessionRecord>>;
  };
  expenses: {
    listCategories: (query?: {
      includeInactive?: boolean;
    }) => Promise<IpcResult<ExpenseCategoryRecord[]>>;
    createCategory: (payload: { name: string }) => Promise<IpcResult<ExpenseCategoryRecord>>;
    updateCategory: (payload: {
      id: string;
      name?: string;
      isActive?: boolean;
    }) => Promise<IpcResult<ExpenseCategoryRecord>>;
    list: (query?: {
      fromDate?: string;
      toDate?: string;
      categoryId?: string;
      paymentMethod?: SupplierPaymentMethod;
      status?: 'ACTIVE' | 'VOIDED';
      search?: string;
      limit?: number;
      cursor?: { expenseDate: string; id: string } | null;
    }) => Promise<IpcResult<ExpenseListResult>>;
    create: (payload: {
      clientRequestId?: string;
      categoryId: string;
      amountPkr: string;
      paymentMethod?: SupplierPaymentMethod;
      expenseDate?: string;
      paidTo?: string | null;
      referenceNo?: string | null;
      description: string;
    }) => Promise<IpcResult<{ expense: ExpenseRecord; idempotentReplay: boolean }>>;
    void: (payload: { id: string; reason: string }) => Promise<IpcResult<ExpenseRecord>>;
  };
  reports: {
    profitLoss: (query?: ProfitLossQuery) => Promise<IpcResult<ProfitLossReport>>;
    dashboard: () => Promise<IpcResult<BusinessDashboardData>>;
    printProfitLoss: (
      payload?: ProfitLossQuery & { printerName?: string },
    ) => Promise<IpcResult<PrintReceiptResult>>;
    stock: (query?: StockReportQuery) => Promise<IpcResult<StockReportData>>;
    printStock: (
      payload?: StockReportQuery & { printerName?: string },
    ) => Promise<IpcResult<PrintReceiptResult>>;
  };
  backups: {
    list: () => Promise<IpcResult<BackupListResult>>;
    create: (payload?: { note?: string }) => Promise<IpcResult<BackupItem>>;
    verify: (payload: { name: string }) => Promise<IpcResult<BackupVerifyResult>>;
    exportToFolder: (payload: { name: string }) => Promise<IpcResult<BackupExportResult>>;
    openFolder: () => Promise<IpcResult<{ opened: boolean; path: string; error: string | null }>>;
    restore: (payload: { name: string; password: string }) => Promise<IpcResult<BackupRestoreResult>>;
    delete: (payload: { name: string }) => Promise<IpcResult<{ deleted: boolean; name: string }>>;
  };
}

export type CashMovementCategory =
  | 'MANUAL_CASH_IN'
  | 'MANUAL_CASH_OUT'
  | 'POS_SALE_CASH'
  | 'SALES_RETURN_CASH_REFUND'
  | 'SALES_EXCHANGE_CASH_IN'
  | 'CUSTOMER_PAYMENT_CASH'
  | 'CUSTOMER_ADVANCE_REFUND_CASH'
  | 'SUPPLIER_PAYMENT_CASH'
  | 'PURCHASE_RETURN_CASH_REFUND'
  | 'SUPPLIER_ADVANCE_REFUND_CASH';

export interface CashMovementRecord {
  id: string;
  cashSessionId: string;
  direction: 'IN' | 'OUT';
  category: CashMovementCategory;
  amountPaisa: string;
  amountDisplay: string;
  reason: string;
  referenceType: string | null;
  referenceId: string | null;
  occurredAt: string;
  actorId: string;
  actorName: string;
}

export interface CashSessionRecord {
  id: string;
  sessionNo: string;
  businessDate: string;
  status: 'OPEN' | 'CLOSED';
  openingFloatPaisa: string;
  openingFloatDisplay: string;
  totalInPaisa: string;
  totalInDisplay: string;
  totalOutPaisa: string;
  totalOutDisplay: string;
  expectedClosingPaisa: string;
  expectedClosingDisplay: string;
  actualCountedPaisa: string | null;
  actualCountedDisplay: string | null;
  variancePaisa: string | null;
  varianceDisplay: string | null;
  openingNotes: string | null;
  closingNotes: string | null;
  openedAt: string;
  closedAt: string | null;
  openedByActorId: string;
  openedByActorName: string;
  closedByActorId: string | null;
  closedByActorName: string | null;
  movementCount: number;
  breakdown: Array<{
    category: CashMovementCategory;
    amountPaisa: string;
    amountDisplay: string;
  }>;
  movements: CashMovementRecord[];
}

export interface CurrentCashSessionState {
  openSession: CashSessionRecord | null;
  lastClosedSession: {
    id: string;
    sessionNo: string;
    businessDate: string;
    actualCountedPaisa: string;
    actualCountedDisplay: string;
    variancePaisa: string;
    varianceDisplay: string;
    closedAt: string | null;
  } | null;
}

export interface CashSessionPage {
  items: CashSessionRecord[];
  nextCursor: { openedAt: string; id: string } | null;
}

export interface ExpenseCategoryRecord {
  id: string;
  name: string;
  isActive: boolean;
  expenseCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface ExpenseRecord {
  id: string;
  expenseNo: string;
  categoryId: string;
  categoryName: string | null;
  amountPaisa: string;
  amountDisplay: string;
  paymentMethod: SupplierPaymentMethod;
  status: 'ACTIVE' | 'VOIDED';
  expenseDate: string;
  paidTo: string | null;
  referenceNo: string | null;
  description: string;
  voidReason: string | null;
  voidedAt: string | null;
  voidedByActorId: string | null;
  voidedByActorName: string | null;
  actorId: string;
  actorName: string;
  createdAt: string;
}

export interface ExpenseListResult {
  summary: {
    totalActivePaisa: string;
    totalActiveDisplay: string;
    cashActivePaisa: string;
    cashActiveDisplay: string;
    nonCashActivePaisa: string;
    nonCashActiveDisplay: string;
    activeCount: number;
    voidedCount: number;
    availableDesigns: Array<{
    id: string;
    name: string;
    designCode: string;
  }>;
  byDesign: Array<{
    designId: string;
    designName: string;
    designCode: string;
    categoryName: string;
    variantCount: number;
    totalUnits: number;
    unknownCostUnits: number;
    fifoCostValuationPaisa: string;
    fifoCostValuationDisplay: string;
    retailValuationPaisa: string;
    retailValuationDisplay: string;
  }>;
  byCategory: Array<{
      categoryId: string;
      categoryName: string;
      totalPaisa: string;
      totalDisplay: string;
      count: number;
    }>;
  };
  items: ExpenseRecord[];
  nextCursor: { expenseDate: string; id: string } | null;
}

export type ProfitLossPeriodMode =
  | 'TODAY'
  | 'YESTERDAY'
  | 'SINGLE_DATE'
  | 'THIS_WEEK'
  | 'PREVIOUS_WEEK'
  | 'THIS_MONTH'
  | 'PREVIOUS_MONTH'
  | 'MONTH'
  | 'THIS_YEAR'
  | 'PREVIOUS_YEAR'
  | 'YEAR'
  | 'CUSTOM';

export interface ProfitLossQuery {
  mode?: ProfitLossPeriodMode;
  date?: string;
  year?: number;
  month?: number;
  fromDate?: string;
  toDate?: string;
}

export interface PnlMetricsSnapshot {
  saleCount: number;
  returnCount: number;
  exchangeCount: number;
  expenseCount: number;
  posSalesRevenuePaisa: string;
  posSalesRevenueDisplay: string;
  exchangeReplacementRevenuePaisa: string;
  exchangeReplacementRevenueDisplay: string;
  grossEligibleRevenuePaisa: string;
  grossEligibleRevenueDisplay: string;
  salesReturnsPaisa: string;
  salesReturnsDisplay: string;
  netRevenuePaisa: string;
  netRevenueDisplay: string;
  totalDiscountsGivenPaisa: string;
  totalDiscountsGivenDisplay: string;
  posSalesKnownCogsPaisa: string;
  posSalesKnownCogsDisplay: string;
  exchangeReplacementKnownCogsPaisa: string;
  exchangeReplacementKnownCogsDisplay: string;
  saleableReturnedKnownCogsPaisa: string;
  saleableReturnedKnownCogsDisplay: string;
  netKnownCogsPaisa: string;
  netKnownCogsDisplay: string;
  unknownCostUnitsSold: number;
  unknownCostUnitsExchangeIssued: number;
  unknownCostUnitsSaleableReturned: number;
  hasUnknownCostExclusion: boolean;
  damagedReturnedCostPaisa: string;
  damagedReturnedCostDisplay: string;
  damagedReturnedUnknownUnits: number;
  damagedWriteOffMemoPaisa: string;
  damagedWriteOffMemoDisplay: string;
  grossProfitPaisa: string;
  grossProfitDisplay: string;
  grossMarginPct: string | null;
  operatingExpensesPaisa: string;
  operatingExpensesDisplay: string;
  expensesByCategory: Array<{
    categoryId: string;
    categoryName: string;
    totalPaisa: string;
    totalDisplay: string;
    count: number;
  }>;
  expensesByMethod: Array<{
    method: SupplierPaymentMethod;
    totalPaisa: string;
    totalDisplay: string;
    count: number;
  }>;
  netProfitPaisa: string;
  netProfitDisplay: string;
}

export interface MonthlyBreakdownRow {
  year: number;
  month: number;
  monthName: string;
  startDate: string;
  endDate: string;
  grossSalesPaisa: string;
  grossSalesDisplay: string;
  salesReturnsPaisa: string;
  salesReturnsDisplay: string;
  netRevenuePaisa: string;
  netRevenueDisplay: string;
  netKnownCogsPaisa: string;
  netKnownCogsDisplay: string;
  grossProfitPaisa: string;
  grossProfitDisplay: string;
  operatingExpensesPaisa: string;
  operatingExpensesDisplay: string;
  netProfitPaisa: string;
  netProfitDisplay: string;
  saleCount: number;
  returnCount: number;
  expenseCount: number;
  hasUnknownCostExclusion: boolean;
}

export interface ProfitLossReport extends PnlMetricsSnapshot {
  period: {
    mode: ProfitLossPeriodMode;
    label: string;
    timeZone: string;
    startDate: string;
    endDate: string;
    startUtc: string;
    nextStartUtc: string;
    year: number | null;
  };
  monthlyBreakdown: MonthlyBreakdownRow[] | null;
  generatedAt: string;
}

export interface BusinessDashboardData {
  timeZone: string;
  businessDate: string;
  monthLabel: string;
  today: PnlMetricsSnapshot & {
    customerCashReceivedPaisa: string;
    customerCashReceivedDisplay: string;
    posCashCollectedPaisa: string;
    posCashCollectedDisplay: string;
    udhaarCashCollectedPaisa: string;
    udhaarCashCollectedDisplay: string;
    exchangeCashCollectedPaisa: string;
    exchangeCashCollectedDisplay: string;
  };
  month: PnlMetricsSnapshot;
  cashDrawer: {
    status: 'OPEN' | 'CLOSED';
    sessionNo: string | null;
    openingFloatPaisa: string | null;
    openingFloatDisplay: string | null;
    totalCashInPaisa: string;
    totalCashInDisplay: string;
    totalCashOutPaisa: string;
    totalCashOutDisplay: string;
    expectedBalancePaisa: string | null;
    expectedBalanceDisplay: string | null;
    breakdown: Array<{
      category: CashMovementCategory;
      amountPaisa: string;
      amountDisplay: string;
    }>;
  };
  accounts: {
    customerOutstandingUdhaarPaisa: string;
    customerOutstandingUdhaarDisplay: string;
    customersWithPendingCount: number;
    supplierPayableBalancePaisa: string;
    supplierPayableBalanceDisplay: string;
    suppliersWithPayableCount: number;
  };
  inventory: {
    totalStockUnits: number;
    activeVariantCount: number;
    lowStockVariantCount: number;
    outOfStockVariantCount: number;
    quarantinedDamagedUnits: number;
  };
  generatedAt: string;
}

export interface StockReportQuery {
  designId?: string;
  categoryId?: string;
  search?: string;
  deadStockDays?: number;
}

export interface StockReportData {
  timeZone: string;
  deadStockDays: number;
  globalLowStockThreshold: number;
  generatedAt: string;
  summary: {
    activeVariantCount: number;
    totalStockUnits: number;
    totalKnownCostUnits: number;
    totalUnknownCostUnits: number;
    fifoCostValuationPaisa: string;
    fifoCostValuationDisplay: string;
    retailValuationPaisa: string;
    retailValuationDisplay: string;
    lowStockCount: number;
    outOfStockCount: number;
    deadStockVariantCount: number;
    deadStockUnits: number;
    deadStockFifoValuePaisa: string;
    deadStockFifoValueDisplay: string;
    quarantinedDamagedUnits: number;
    quarantinedDamagedCostPaisa: string;
    quarantinedDamagedCostDisplay: string;
  };
  availableDesigns: Array<{
    id: string;
    name: string;
    designCode: string;
  }>;
  byDesign: Array<{
    designId: string;
    designName: string;
    designCode: string;
    categoryName: string;
    variantCount: number;
    totalUnits: number;
    unknownCostUnits: number;
    fifoCostValuationPaisa: string;
    fifoCostValuationDisplay: string;
    retailValuationPaisa: string;
    retailValuationDisplay: string;
  }>;
  byCategory: Array<{
    categoryId: string;
    categoryName: string;
    variantCount: number;
    totalUnits: number;
    unknownCostUnits: number;
    fifoCostValuationPaisa: string;
    fifoCostValuationDisplay: string;
    retailValuationPaisa: string;
    retailValuationDisplay: string;
  }>;
  valuationRows: Array<{
    variantId: string;
    sku: string;
    designName: string;
    designCode: string;
    categoryName: string;
    sizeName: string;
    colorName: string;
    sellingPricePaisa: string;
    sellingPriceDisplay: string;
    totalUnits: number;
    knownCostUnits: number;
    unknownCostUnits: number;
    fifoCostValuationPaisa: string;
    fifoCostValuationDisplay: string;
    retailValuationPaisa: string;
    retailValuationDisplay: string;
    lowStockThreshold: number;
    status: 'OUT_OF_STOCK' | 'LOW_STOCK' | 'HEALTHY';
    lastSoldAt: string | null;
  }>;
  unknownCostBatches: Array<{
    batchId: string;
    variantId: string;
    sku: string;
    designName: string;
    categoryName: string;
    sizeName: string;
    colorName: string;
    sourceType: string;
    sourceRef: string | null;
    receivedQty: number;
    remainingQty: number;
    receivedAt: string;
  }>;
  lowStockItems: Array<{
    variantId: string;
    sku: string;
    designName: string;
    categoryName: string;
    sizeName: string;
    colorName: string;
    remainingQty: number;
    threshold: number;
    severity: 'OUT_OF_STOCK' | 'LOW_STOCK';
    sellingPriceDisplay: string;
  }>;
  deadStockItems: Array<{
    variantId: string;
    sku: string;
    designName: string;
    categoryName: string;
    sizeName: string;
    colorName: string;
    remainingQty: number;
    unknownCostUnits: number;
    fifoCostValuationPaisa: string;
    fifoCostValuationDisplay: string;
    retailValuationDisplay: string;
    lastSoldAt: string | null;
    oldestBatchReceivedAt: string;
    daysIdle: number;
  }>;
}

export interface BackupItem {
  name: string;
  kind: 'WORKSPACE_BUNDLE' | 'SQLITE_FILE';
  createdAt: string;
  sizeBytes: number;
  appVersion: string | null;
  imageCount: number;
  dbSha256: string | null;
}

export interface BackupListResult {
  backupsDir: string;
  currentDbSizeBytes: number;
  items: BackupItem[];
}

export interface BackupVerifyResult {
  name: string;
  kind: 'WORKSPACE_BUNDLE' | 'SQLITE_FILE';
  valid: boolean;
  message: string;
  verifiedAt: string;
  imageCount?: number;
  dbSha256?: string;
}

export interface BackupExportResult {
  cancelled: boolean;
  name: string;
  kind?: 'WORKSPACE_BUNDLE' | 'SQLITE_FILE';
  exportedPath: string | null;
}

export interface BackupRestoreResult {
  restored: boolean;
  name: string;
  kind: 'WORKSPACE_BUNDLE' | 'SQLITE_FILE';
  requiresRelogin: boolean;
}

declare global {
  interface Window {
    poshak?: PoshakBridge;
  }
}
