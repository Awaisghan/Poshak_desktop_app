import { useState } from 'react';
import { PosCheckoutTab } from './PosCheckoutTab';
import { SalesHistoryTab } from './SalesHistoryTab';

export function PosWorkspace() {
  const [tab, setTab] = useState<'checkout' | 'history'>('checkout');

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div style={{ display: 'flex', gap: 8 }}>
        <button
          type="button"
          className={`btn ${tab === 'checkout' ? 'btn-primary' : ''}`}
          onClick={() => setTab('checkout')}
        >
          POS Checkout
        </button>
        <button
          type="button"
          className={`btn ${tab === 'history' ? 'btn-primary' : ''}`}
          onClick={() => setTab('history')}
        >
          Sales History & Receipts
        </button>
      </div>

      {tab === 'checkout' ? <PosCheckoutTab /> : <SalesHistoryTab />}
    </div>
  );
}
