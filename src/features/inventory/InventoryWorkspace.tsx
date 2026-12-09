import { useState } from 'react';
import { LiveInventoryTab } from './LiveInventoryTab';
import { MovementLedgerTab } from './MovementLedgerTab';

export function InventoryWorkspace() {
  const [tab, setTab] = useState<'live' | 'movements'>('live');

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div style={{ display: 'flex', gap: 8 }}>
        <button
          type="button"
          className={`btn ${tab === 'live' ? 'btn-primary' : ''}`}
          onClick={() => setTab('live')}
        >
          Live Inventory & Batches
        </button>
        <button
          type="button"
          className={`btn ${tab === 'movements' ? 'btn-primary' : ''}`}
          onClick={() => setTab('movements')}
        >
          Stock Movement Ledger
        </button>
      </div>

      {tab === 'live' ? <LiveInventoryTab /> : <MovementLedgerTab />}
    </div>
  );
}
