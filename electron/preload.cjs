const { contextBridge, ipcRenderer } = require('electron');

/**
 * Strict preload bridge.
 * Never expose raw ipcRenderer, Node APIs, filesystem, or database handles.
 */
contextBridge.exposeInMainWorld('poshak', {
  appName: 'POSHAK',
  platform: process.platform,
  auth: {
    getStatus: () => ipcRenderer.invoke('poshak:auth:get-status'),
    setupOwner: (payload) => ipcRenderer.invoke('poshak:auth:setup-owner', payload),
    login: (payload) => ipcRenderer.invoke('poshak:auth:login', payload),
    logout: () => ipcRenderer.invoke('poshak:auth:logout'),
    changePassword: (payload) => ipcRenderer.invoke('poshak:auth:change-password', payload),
  },
  system: {
    getInfo: () => ipcRenderer.invoke('poshak:system:get-info'),
    healthCheck: () => ipcRenderer.invoke('poshak:system:health-check'),
  },
  settings: {
    list: () => ipcRenderer.invoke('poshak:settings:list'),
    update: (updates) => ipcRenderer.invoke('poshak:settings:update', { updates }),
  },
  audit: {
    list: (query) => ipcRenderer.invoke('poshak:audit:list', query),
  },
  catalog: {
    listCategories: (query) => ipcRenderer.invoke('poshak:catalog:categories:list', query),
    createCategory: (payload) => ipcRenderer.invoke('poshak:catalog:categories:create', payload),
    updateCategory: (payload) => ipcRenderer.invoke('poshak:catalog:categories:update', payload),
    listSizes: (query) => ipcRenderer.invoke('poshak:catalog:sizes:list', query),
    createSize: (payload) => ipcRenderer.invoke('poshak:catalog:sizes:create', payload),
    updateSize: (payload) => ipcRenderer.invoke('poshak:catalog:sizes:update', payload),
    listColors: (query) => ipcRenderer.invoke('poshak:catalog:colors:list', query),
    createColor: (payload) => ipcRenderer.invoke('poshak:catalog:colors:create', payload),
    updateColor: (payload) => ipcRenderer.invoke('poshak:catalog:colors:update', payload),
  },
  designs: {
    list: (query) => ipcRenderer.invoke('poshak:designs:list', query),
    create: (payload) => ipcRenderer.invoke('poshak:designs:create', payload),
    update: (payload) => ipcRenderer.invoke('poshak:designs:update', payload),
    getImage: (filename) => ipcRenderer.invoke('poshak:designs:get-image', { filename }),
  },
  variants: {
    list: (query) => ipcRenderer.invoke('poshak:variants:list', query),
    create: (payload) => ipcRenderer.invoke('poshak:variants:create', payload),
    bulkCreate: (payload) => ipcRenderer.invoke('poshak:variants:bulk-create', payload),
    update: (payload) => ipcRenderer.invoke('poshak:variants:update', payload),
  },
  barcodes: {
    list: (query) => ipcRenderer.invoke('poshak:barcodes:list', query),
    generateInternal: (payload) => ipcRenderer.invoke('poshak:barcodes:generate-internal', payload),
    mapSupplier: (payload) => ipcRenderer.invoke('poshak:barcodes:map-supplier', payload),
    setPrimary: (payload) => ipcRenderer.invoke('poshak:barcodes:set-primary', payload),
    replace: (payload) => ipcRenderer.invoke('poshak:barcodes:replace', payload),
    deactivate: (payload) => ipcRenderer.invoke('poshak:barcodes:deactivate', payload),
    lookup: (payload) => ipcRenderer.invoke('poshak:barcodes:lookup', payload),
  },
  labels: {
    listPrinters: () => ipcRenderer.invoke('poshak:labels:printers'),
    print: (payload) => ipcRenderer.invoke('poshak:labels:print', payload),
  },
  inventory: {
    list: (query) => ipcRenderer.invoke('poshak:inventory:list', query),
    listBatches: (query) => ipcRenderer.invoke('poshak:inventory:batches:list', query),
    listMovements: (query) => ipcRenderer.invoke('poshak:inventory:movements:list', query),
    receive: (payload) => ipcRenderer.invoke('poshak:inventory:receive', payload),
    adjust: (payload) => ipcRenderer.invoke('poshak:inventory:adjust', payload),
    updateThreshold: (payload) => ipcRenderer.invoke('poshak:inventory:threshold:update', payload),
    verifyIntegrity: (query) => ipcRenderer.invoke('poshak:inventory:verify-integrity', query),
    getOpeningStatus: () => ipcRenderer.invoke('poshak:inventory:opening-stock:status'),
    previewOpeningImport: (payload) =>
      ipcRenderer.invoke('poshak:inventory:opening-stock:preview', payload),
    commitOpeningImport: (payload) =>
      ipcRenderer.invoke('poshak:inventory:opening-stock:commit', payload),
  },
  suppliers: {
    list: (query) => ipcRenderer.invoke('poshak:suppliers:list', query),
    get: (query) => ipcRenderer.invoke('poshak:suppliers:get', query),
    summary: () => ipcRenderer.invoke('poshak:suppliers:summary'),
    verifyReconciliation: (query) =>
      ipcRenderer.invoke('poshak:suppliers:verify-reconciliation', query),
    create: (payload) => ipcRenderer.invoke('poshak:suppliers:create', payload),
    update: (payload) => ipcRenderer.invoke('poshak:suppliers:update', payload),
    archive: (payload) => ipcRenderer.invoke('poshak:suppliers:archive', payload),
    restore: (payload) => ipcRenderer.invoke('poshak:suppliers:restore', payload),
    recordPayment: (payload) => ipcRenderer.invoke('poshak:suppliers:record-payment', payload),
    reversePayment: (payload) => ipcRenderer.invoke('poshak:suppliers:reverse-payment', payload),
    applyAdvance: (payload) => ipcRenderer.invoke('poshak:suppliers:apply-advance', payload),
    reverseAdvanceApplication: (payload) =>
      ipcRenderer.invoke('poshak:suppliers:reverse-advance-application', payload),
    allocateReturnCredit: (payload) =>
      ipcRenderer.invoke('poshak:suppliers:allocate-return-credit', payload),
    reverseReturnCreditAllocation: (payload) =>
      ipcRenderer.invoke('poshak:suppliers:reverse-return-credit-allocation', payload),
    refundAdvance: (payload) => ipcRenderer.invoke('poshak:suppliers:refund-advance', payload),
    listPayments: (query) => ipcRenderer.invoke('poshak:suppliers:list-payments', query),
    getPayment: (query) => ipcRenderer.invoke('poshak:suppliers:get-payment', query),
    ledger: (query) => ipcRenderer.invoke('poshak:suppliers:ledger', query),
    printPaymentReceipt: (payload) =>
      ipcRenderer.invoke('poshak:suppliers:print-payment-receipt', payload),
    printStatement: (payload) => ipcRenderer.invoke('poshak:suppliers:print-statement', payload),
  },
  purchaseReturns: {
    getContext: (query) => ipcRenderer.invoke('poshak:purchase-returns:get-context', query),
    create: (payload) => ipcRenderer.invoke('poshak:purchase-returns:create', payload),
    list: (query) => ipcRenderer.invoke('poshak:purchase-returns:list', query),
    get: (query) => ipcRenderer.invoke('poshak:purchase-returns:get', query),
  },
  purchases: {
    list: (query) => ipcRenderer.invoke('poshak:purchases:list', query),
    get: (query) => ipcRenderer.invoke('poshak:purchases:get', query),
    createDraft: (payload) => ipcRenderer.invoke('poshak:purchases:create-draft', payload),
    updateDraft: (payload) => ipcRenderer.invoke('poshak:purchases:update-draft', payload),
    deleteDraft: (payload) => ipcRenderer.invoke('poshak:purchases:delete-draft', payload),
    confirm: (payload) => ipcRenderer.invoke('poshak:purchases:confirm', payload),
    void: (payload) => ipcRenderer.invoke('poshak:purchases:void', payload),
  },
  sales: {
    lookupBarcode: (payload) => ipcRenderer.invoke('poshak:sales:lookup-barcode', payload),
    create: (payload) => ipcRenderer.invoke('poshak:sales:create', payload),
    list: (query) => ipcRenderer.invoke('poshak:sales:list', query),
    get: (query) => ipcRenderer.invoke('poshak:sales:get', query),
    printReceipt: (payload) => ipcRenderer.invoke('poshak:sales:print-receipt', payload),
  },
  returns: {
    getSaleContext: (query) => ipcRenderer.invoke('poshak:returns:get-sale-context', query),
    create: (payload) => ipcRenderer.invoke('poshak:returns:create', payload),
    list: (query) => ipcRenderer.invoke('poshak:returns:list', query),
    get: (query) => ipcRenderer.invoke('poshak:returns:get', query),
    printReceipt: (payload) => ipcRenderer.invoke('poshak:returns:print-receipt', payload),
  },
  damagedStock: {
    list: (query) => ipcRenderer.invoke('poshak:damaged-stock:list', query),
    transition: (payload) => ipcRenderer.invoke('poshak:damaged-stock:transition', payload),
  },
  customers: {
    list: (query) => ipcRenderer.invoke('poshak:customers:list', query),
    get: (query) => ipcRenderer.invoke('poshak:customers:get', query),
    summary: () => ipcRenderer.invoke('poshak:customers:summary'),
    verifyReconciliation: (query) =>
      ipcRenderer.invoke('poshak:customers:verify-reconciliation', query),
    create: (payload) => ipcRenderer.invoke('poshak:customers:create', payload),
    update: (payload) => ipcRenderer.invoke('poshak:customers:update', payload),
    archive: (payload) => ipcRenderer.invoke('poshak:customers:archive', payload),
    restore: (payload) => ipcRenderer.invoke('poshak:customers:restore', payload),
    receivePayment: (payload) => ipcRenderer.invoke('poshak:customers:receive-payment', payload),
    reversePayment: (payload) => ipcRenderer.invoke('poshak:customers:reverse-payment', payload),
    applyAdvance: (payload) => ipcRenderer.invoke('poshak:customers:apply-advance', payload),
    reverseAdvanceApplication: (payload) =>
      ipcRenderer.invoke('poshak:customers:reverse-advance-application', payload),
    allocateReturnCredit: (payload) =>
      ipcRenderer.invoke('poshak:customers:allocate-return-credit', payload),
    reverseReturnCreditAllocation: (payload) =>
      ipcRenderer.invoke('poshak:customers:reverse-return-credit-allocation', payload),
    refundAdvance: (payload) => ipcRenderer.invoke('poshak:customers:refund-advance', payload),
    listPayments: (query) => ipcRenderer.invoke('poshak:customers:list-payments', query),
    getPayment: (query) => ipcRenderer.invoke('poshak:customers:get-payment', query),
    ledger: (query) => ipcRenderer.invoke('poshak:customers:ledger', query),
    printPaymentReceipt: (payload) =>
      ipcRenderer.invoke('poshak:customers:print-payment-receipt', payload),
    printStatement: (payload) => ipcRenderer.invoke('poshak:customers:print-statement', payload),
  },
  cash: {
    current: () => ipcRenderer.invoke('poshak:cash:current'),
    open: (payload) => ipcRenderer.invoke('poshak:cash:open', payload),
    recordMovement: (payload) => ipcRenderer.invoke('poshak:cash:movement', payload),
    close: (payload) => ipcRenderer.invoke('poshak:cash:close', payload),
    list: (query) => ipcRenderer.invoke('poshak:cash:list', query),
    get: (query) => ipcRenderer.invoke('poshak:cash:get', query),
  },
  expenses: {
    listCategories: (query) => ipcRenderer.invoke('poshak:expenses:categories:list', query),
    createCategory: (payload) => ipcRenderer.invoke('poshak:expenses:categories:create', payload),
    updateCategory: (payload) => ipcRenderer.invoke('poshak:expenses:categories:update', payload),
    list: (query) => ipcRenderer.invoke('poshak:expenses:list', query),
    create: (payload) => ipcRenderer.invoke('poshak:expenses:create', payload),
    void: (payload) => ipcRenderer.invoke('poshak:expenses:void', payload),
  },
  reports: {
    profitLoss: (query) => ipcRenderer.invoke('poshak:reports:profit-loss', query),
    dashboard: () => ipcRenderer.invoke('poshak:reports:dashboard'),
    printProfitLoss: (payload) => ipcRenderer.invoke('poshak:reports:print-profit-loss', payload),
    stock: (query) => ipcRenderer.invoke('poshak:reports:stock', query),
    printStock: (payload) => ipcRenderer.invoke('poshak:reports:print-stock', payload),
  },
  backups: {
    list: () => ipcRenderer.invoke('poshak:backups:list'),
    create: (payload) => ipcRenderer.invoke('poshak:backups:create', payload),
    verify: (payload) => ipcRenderer.invoke('poshak:backups:verify', payload),
    exportToFolder: (payload) => ipcRenderer.invoke('poshak:backups:export', payload),
    openFolder: () => ipcRenderer.invoke('poshak:backups:open-folder'),
    restore: (payload) => ipcRenderer.invoke('poshak:backups:restore', payload),
    delete: (payload) => ipcRenderer.invoke('poshak:backups:delete', payload),
  },
});
