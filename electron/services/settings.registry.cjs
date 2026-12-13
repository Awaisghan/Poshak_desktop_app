const { z } = require('zod');
const { AppError } = require('../utils/errors.cjs');

const booleanStringSchema = z.enum(['true', 'false']);

/**
 * Known AppSetting key/type registry.
 * Unknown keys are rejected to prevent unvalidated configuration injection.
 */
const SETTINGS_REGISTRY = [
  {
    key: 'shop.name',
    label: 'Shop Name',
    category: 'shop',
    valueType: 'string',
    defaultValue: 'POSHAK',
    description: 'Displayed on receipts and reports.',
    isSensitive: false,
    schema: z.string().trim().min(1, 'Shop name is required').max(100),
  },
  {
    key: 'shop.tagline',
    label: 'Shop Tagline',
    category: 'shop',
    valueType: 'string',
    defaultValue: 'Cloth & Ready-Made Garments',
    description: 'Subtitle printed below the shop name on receipts.',
    isSensitive: false,
    schema: z.string().trim().max(120),
  },
  {
    key: 'shop.phone',
    label: 'Shop Phone / WhatsApp 1',
    category: 'shop',
    valueType: 'string',
    defaultValue: '0313-9888606',
    description: 'Primary WhatsApp/contact number printed on receipts.',
    isSensitive: false,
    schema: z.string().trim().max(30),
  },
  {
    key: 'shop.whatsapp',
    label: 'Shop Phone / WhatsApp 2',
    category: 'shop',
    valueType: 'string',
    defaultValue: '0335-9519574',
    description: 'Secondary WhatsApp/contact number printed on receipts.',
    isSensitive: false,
    schema: z.string().trim().max(30),
  },
  {
    key: 'shop.address',
    label: 'Shop Address',
    category: 'shop',
    valueType: 'string',
    defaultValue: 'Ittefaq Market, Near Sheikh Baba Mazar, Zyarat Road, Pabbi',
    description: 'Street / market address printed on receipts.',
    isSensitive: false,
    schema: z.string().trim().max(250),
  },
  {
    key: 'shop.city',
    label: 'City',
    category: 'shop',
    valueType: 'string',
    defaultValue: '',
    description: 'City name for shop profile.',
    isSensitive: false,
    schema: z.string().trim().max(60),
  },
  {
    key: 'shop.timezone',
    label: 'Business Timezone',
    category: 'shop',
    valueType: 'string',
    defaultValue: 'Asia/Karachi',
    description: 'IANA timezone used for daily, weekly, monthly, and yearly reporting boundaries.',
    isSensitive: false,
    schema: z
      .string()
      .trim()
      .min(1, 'Timezone is required')
      .max(64)
      .refine((v) => {
        try {
          new Intl.DateTimeFormat('en-US', { timeZone: v });
          return true;
        } catch {
          return false;
        }
      }, 'Must be a valid IANA timezone (e.g. Asia/Karachi)'),
  },
  {
    key: 'pos.defaultCurrency',
    label: 'Currency',
    category: 'pos',
    valueType: 'string',
    defaultValue: 'PKR',
    description: 'Primary shop currency (Pakistani Rupee).',
    isSensitive: false,
    schema: z.literal('PKR'),
  },
  {
    key: 'pos.allowNegativeStock',
    label: 'Allow Negative Stock',
    category: 'pos',
    valueType: 'boolean',
    defaultValue: 'false',
    description: 'Keep disabled unless explicitly approved for special cases.',
    isSensitive: false,
    schema: booleanStringSchema,
  },
  {
    key: 'pos.allowPriceOverride',
    label: 'Allow POS Price Override',
    category: 'pos',
    valueType: 'boolean',
    defaultValue: 'true',
    description: 'Allow editing item selling price during POS checkout for bargaining / non-fixed price sales.',
    isSensitive: false,
    schema: booleanStringSchema,
  },
  {
    key: 'receipt.footer',
    label: 'Receipt Footer Message',
    category: 'pos',
    valueType: 'string',
    defaultValue: 'Thank you for shopping at PoShak Palace!',
    description: 'Footer note printed at the bottom of sales receipts.',
    isSensitive: false,
    schema: z.string().trim().max(200),
  },
  {
    key: 'receipt.policy',
    label: 'Receipt Return Policy (Urdu / English)',
    category: 'pos',
    valueType: 'string',
    defaultValue: 'خریدا ہوا مال واپس نہیں ہو سکتا',
    description: 'Policy notice printed above the receipt footer.',
    isSensitive: false,
    schema: z.string().trim().max(300),
  },
  {
    key: 'receipt.socialIds',
    label: 'Social Media IDs (TikTok / Instagram)',
    category: 'pos',
    valueType: 'string',
    defaultValue: 'tiktok.com/@poshak.palace | tiktok.com/@bilalposhak1',
    description: 'Optional TikTok / Instagram / Facebook handles printed on receipts.',
    isSensitive: false,
    schema: z.string().trim().max(200),
  },
  {
    key: 'receipt.paperWidthMm',
    label: 'Receipt Paper Width (mm)',
    category: 'pos',
    valueType: 'string',
    defaultValue: '80',
    description: 'Thermal receipt paper width (58mm or 80mm).',
    isSensitive: false,
    schema: z.enum(['58', '80']),
  },
  {
    key: 'receipt.printerName',
    label: 'Default Receipt Printer',
    category: 'pos',
    valueType: 'string',
    defaultValue: '',
    description: 'Optional preferred receipt printer name. Leave blank to choose in print dialog.',
    isSensitive: false,
    schema: z.string().trim().max(150),
  },
  {
    key: 'backup.autoEnabled',
    label: 'Automatic Local Backups',
    category: 'backup',
    valueType: 'boolean',
    defaultValue: 'true',
    description: 'Automatically create verified local database backups.',
    isSensitive: false,
    schema: booleanStringSchema,
  },
  {
    key: 'backup.retentionCount',
    label: 'Backup Retention Count',
    category: 'backup',
    valueType: 'number',
    defaultValue: '14',
    description: 'Number of recent automatic backups to keep (1–90).',
    isSensitive: false,
    schema: z
      .string()
      .trim()
      .regex(/^\d+$/, 'Must be a whole number')
      .refine((v) => {
        const n = Number(v);
        return n >= 1 && n <= 90;
      }, 'Retention count must be between 1 and 90'),
  },
  {
    key: 'labels.preset',
    label: 'Label Size Preset',
    category: 'labels',
    valueType: 'string',
    defaultValue: '50x25',
    description: 'Default thermal label dimensions preset (50x25, 50x30, 40x30, or custom).',
    isSensitive: false,
    schema: z.enum(['50x25', '50x30', '40x30', 'custom']),
  },
  {
    key: 'labels.widthMm',
    label: 'Label Width (mm)',
    category: 'labels',
    valueType: 'number',
    defaultValue: '50',
    description: 'Thermal label width in millimeters (20–120). Windows printer driver must support this paper size.',
    isSensitive: false,
    schema: z
      .string()
      .trim()
      .regex(/^\d+$/, 'Must be a whole number')
      .refine((v) => {
        const n = Number(v);
        return n >= 20 && n <= 120;
      }, 'Label width must be between 20 and 120 mm'),
  },
  {
    key: 'labels.heightMm',
    label: 'Label Height (mm)',
    category: 'labels',
    valueType: 'number',
    defaultValue: '25',
    description: 'Thermal label height in millimeters (15–120). Windows printer driver must support this paper size.',
    isSensitive: false,
    schema: z
      .string()
      .trim()
      .regex(/^\d+$/, 'Must be a whole number')
      .refine((v) => {
        const n = Number(v);
        return n >= 15 && n <= 120;
      }, 'Label height must be between 15 and 120 mm'),
  },
  {
    key: 'labels.showPrice',
    label: 'Show Price on Label',
    category: 'labels',
    valueType: 'boolean',
    defaultValue: 'true',
    description: 'Include retail PKR price on printed product labels.',
    isSensitive: false,
    schema: booleanStringSchema,
  },
  {
    key: 'labels.printerName',
    label: 'Default Label Printer',
    category: 'labels',
    valueType: 'string',
    defaultValue: '',
    description: 'Optional preferred printer name. Leave blank to choose in the print dialog.',
    isSensitive: false,
    schema: z.string().trim().max(150),
  },
  {
    key: 'inventory.defaultLowStockThreshold',
    label: 'Default Low-Stock Threshold',
    category: 'inventory',
    valueType: 'number',
    defaultValue: '2',
    description: 'Default minimum stock pieces before a variant is flagged as low stock (overridable per variant).',
    isSensitive: false,
    schema: z
      .string()
      .trim()
      .regex(/^\d+$/, 'Must be a whole number')
      .refine((v) => {
        const n = Number(v);
        return n >= 0 && n <= 10000;
      }, 'Threshold must be between 0 and 10000'),
  },
];

const SETTINGS_REGISTRY_MAP = new Map(SETTINGS_REGISTRY.map((entry) => [entry.key, entry]));

/**
 * Validates a setting key and raw string value against the known registry.
 *
 * @param {string} key
 * @param {string} rawValue
 */
function validateSettingEntry(key, rawValue) {
  const def = SETTINGS_REGISTRY_MAP.get(key);
  if (!def) {
    throw new AppError('UNKNOWN_SETTING', `Unknown setting key: "${key}"`);
  }
  const parsed = def.schema.parse(rawValue);
  return { def, value: parsed };
}

module.exports = {
  SETTINGS_REGISTRY,
  SETTINGS_REGISTRY_MAP,
  validateSettingEntry,
};
