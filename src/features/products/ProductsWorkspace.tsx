import { useState } from 'react';
import { CatalogAttributesTab } from './CatalogAttributesTab';
import { ProductDesignsTab } from './ProductDesignsTab';
import { ProductVariantsTab } from './ProductVariantsTab';
import { BarcodeLookupTab } from '../barcodes/BarcodeLookupTab';

export function ProductsWorkspace() {
  const [tab, setTab] = useState<'designs' | 'variants' | 'barcodes' | 'attributes'>('designs');

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <button
          type="button"
          className={`btn ${tab === 'designs' ? 'btn-primary' : ''}`}
          onClick={() => setTab('designs')}
        >
          Product Designs
        </button>
        <button
          type="button"
          className={`btn ${tab === 'variants' ? 'btn-primary' : ''}`}
          onClick={() => setTab('variants')}
        >
          Product Variants & SKUs
        </button>
        <button
          type="button"
          className={`btn ${tab === 'barcodes' ? 'btn-primary' : ''}`}
          onClick={() => setTab('barcodes')}
        >
          Barcode Lookup
        </button>
        <button
          type="button"
          className={`btn ${tab === 'attributes' ? 'btn-primary' : ''}`}
          onClick={() => setTab('attributes')}
        >
          Categories, Sizes & Colors
        </button>
      </div>

      {tab === 'designs' ? (
        <ProductDesignsTab />
      ) : tab === 'variants' ? (
        <ProductVariantsTab />
      ) : tab === 'barcodes' ? (
        <BarcodeLookupTab />
      ) : (
        <CatalogAttributesTab />
      )}
    </div>
  );
}
