import { useState } from 'react';
import { ProcessReturnTab } from './ProcessReturnTab';
import { ReturnHistoryTab } from './ReturnHistoryTab';
import { DamagedStockTab } from './DamagedStockTab';

export function ReturnsWorkspace() {
  const [tab, setTab] = useState<'process' | 'history' | 'damaged'>('process');

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <button
          type="button"
          className={`btn ${tab === 'process' ? 'btn-primary' : ''}`}
          onClick={() => setTab('process')}
        >
          New Return / Exchange
        </button>
        <button
          type="button"
          className={`btn ${tab === 'history' ? 'btn-primary' : ''}`}
          onClick={() => setTab('history')}
        >
          Return History & Receipts
        </button>
        <button
          type="button"
          className={`btn ${tab === 'damaged' ? 'btn-primary' : ''}`}
          onClick={() => setTab('damaged')}
        >
          Damaged Stock Quarantine
        </button>
      </div>

      {tab === 'process' ? (
        <ProcessReturnTab />
      ) : tab === 'history' ? (
        <ReturnHistoryTab />
      ) : (
        <DamagedStockTab />
      )}
    </div>
  );
}
