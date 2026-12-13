import type { LucideIcon } from 'lucide-react';
import {
  Activity,
  BarChart3,
  Barcode,
  Boxes,
  ClipboardList,
  DatabaseBackup,
  FileSpreadsheet,
  LayoutDashboard,
  Package,
  Receipt,
  RotateCcw,
  Settings,
  ShoppingCart,
  Truck,
  Users,
  Wallet,
} from 'lucide-react';

export type ModuleId =
  | 'dashboard'
  | 'pos'
  | 'returns'
  | 'products'
  | 'barcodes'
  | 'purchases'
  | 'inventory'
  | 'customers'
  | 'suppliers'
  | 'cash'
  | 'expenses'
  | 'reports-pl'
  | 'reports-stock'
  | 'audit'
  | 'backups'
  | 'settings';

export interface NavItem {
  id: ModuleId;
  label: string;
  icon: LucideIcon;
  phase: number;
  ready?: boolean;
}

export interface NavGroup {
  label: string;
  items: NavItem[];
}

export const NAV_GROUPS: NavGroup[] = [
  {
    label: 'Daily Operations',
    items: [
      { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard, phase: 0, ready: true },
      { id: 'pos', label: 'POS / Sales', icon: ShoppingCart, phase: 3, ready: true },
      { id: 'returns', label: 'Returns & Exchanges', icon: RotateCcw, phase: 3, ready: true },
    ],
  },
  {
    label: 'Catalog & Stock',
    items: [
      { id: 'products', label: 'Catalog & Designs', icon: Package, phase: 2, ready: true },
      { id: 'barcodes', label: 'Barcodes & Labels', icon: Barcode, phase: 3, ready: true },
      { id: 'purchases', label: 'Purchases', icon: ClipboardList, phase: 3, ready: true },
      { id: 'inventory', label: 'Inventory & Batches', icon: Boxes, phase: 2, ready: true },
    ],
  },
  {
    label: 'Accounts & Finance',
    items: [
      { id: 'customers', label: 'Customers & Udhaar', icon: Users, phase: 4, ready: true },
      { id: 'suppliers', label: 'Suppliers', icon: Truck, phase: 3, ready: true },
      { id: 'cash', label: 'Cash Management', icon: Wallet, phase: 5, ready: true },
      { id: 'expenses', label: 'Expenses', icon: Receipt, phase: 6, ready: true },
    ],
  },
  {
    label: 'Reports & System',
    items: [
      { id: 'reports-pl', label: 'Profit & Loss', icon: BarChart3, phase: 5, ready: true },
      { id: 'reports-stock', label: 'Stock Reports', icon: FileSpreadsheet, phase: 5, ready: true },
      { id: 'audit', label: 'Audit Logs', icon: Activity, phase: 1, ready: true },
      { id: 'backups', label: 'Local Backups', icon: DatabaseBackup, phase: 9, ready: true },
      { id: 'settings', label: 'Settings', icon: Settings, phase: 1, ready: true },
    ],
  },
];

export const ALL_NAV_ITEMS: NavItem[] = NAV_GROUPS.flatMap((g) => g.items);
