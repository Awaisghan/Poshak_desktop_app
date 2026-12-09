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

export interface SupplierItem {
  id: string;
  name: string;
  phone: string | null;
  email: string | null;
  address: string | null;
  notes: string | null;
  isActive: boolean;
  invoiceCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface SupplierDetail extends SupplierItem {
  recentInvoices: Array<{
    id: string;
    invoiceNo: string | null;
    supplierInvoiceNo: string | null;
    invoiceDate: string;
    status: PurchaseInvoiceStatus;
    grandTotalPaisa: string;
    createdAt: string;
  }>;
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
  status: 'COMPLETED';
  subtotalPaisa: string;
  subtotalDisplay: string;
  itemDiscountTotalPaisa: string;
  itemDiscountTotalDisplay: string;
  invoiceDiscountPaisa: string;
  invoiceDiscountDisplay: string;
  grandTotalPaisa: string;
  grandTotalDisplay: string;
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
  | 'CASH_ADDITIONAL_PAYMENT'
  | 'EVEN_EXCHANGE'
  | 'NO_CASH_MOVEMENT';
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
  cashRefundPaisa: string;
  cashRefundDisplay: string;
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
  settlement: {
    id: string;
    direction: 'OUTBOUND_REFUND' | 'INBOUND_PAYMENT' | 'NONE';
    method: 'CASH' | 'NONE';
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

export interface SupplierItem {
  id: string;
  name: string;
  phone: string | null;
  email: string | null;
  address: string | null;
  notes: string | null;
  isActive: boolean;
  invoiceCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface SupplierDetail extends SupplierItem {
  recentInvoices: Array<{
    id: string;
    invoiceNo: string | null;
    supplierInvoiceNo: string | null;
    invoiceDate: string;
    status: PurchaseInvoiceStatus;
    grandTotalPaisa: string;
    createdAt: string;
  }>;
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
  status: 'COMPLETED';
  subtotalPaisa: string;
  subtotalDisplay: string;
  itemDiscountTotalPaisa: string;
  itemDiscountTotalDisplay: string;
  invoiceDiscountPaisa: string;
  invoiceDiscountDisplay: string;
  grandTotalPaisa: string;
  grandTotalDisplay: string;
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
  | 'CASH_ADDITIONAL_PAYMENT'
  | 'EVEN_EXCHANGE'
  | 'NO_CASH_MOVEMENT';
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
  cashRefundPaisa: string;
  cashRefundDisplay: string;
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
  settlement: {
    id: string;
    direction: 'OUTBOUND_REFUND' | 'INBOUND_PAYMENT' | 'NONE';
    method: 'CASH' | 'NONE';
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
    }) => Promise<IpcResult<SupplierPage>>;
    get: (query: { id: string }) => Promise<IpcResult<SupplierDetail>>;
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
      invoiceDiscountPkr?: string;
      amountReceivedPkr: string;
      notes?: string | null;
      items: Array<{ variantId: string; quantity: number; discountPkr?: string }>;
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
}

declare global {
  interface Window {
    poshak?: PoshakBridge;
  }
}
