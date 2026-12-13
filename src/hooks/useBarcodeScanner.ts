import { useEffect, useRef } from 'react';

const MAX_INTER_KEY_MS = 120;
const MIN_SCAN_LENGTH = 4;
const AUTO_FLUSH_MIN_LENGTH = 6;
const AUTO_FLUSH_IDLE_MS = 180;

export function isEditableOrModalElement(el: {
  tagName?: string;
  isContentEditable?: boolean;
  getAttribute?: (name: string) => string | null;
  closest?: (selector: string) => unknown;
} | null): boolean {
  if (!el || typeof el.tagName !== 'string') {
    return false;
  }

  const tag = el.tagName.toLowerCase();
  if (tag === 'input' || tag === 'textarea' || tag === 'select') {
    return true;
  }

  if (el.isContentEditable || el.getAttribute?.('contenteditable') === 'true') {
    return true;
  }

  if (el.closest?.('[role="dialog"]') || el.closest?.('.modal-backdrop')) {
    return true;
  }

  return false;
}

export interface UseBarcodeScannerOptions {
  enabled: boolean;
  onScan: (code: string) => void;
}

/**
 * Safe global USB HID keyboard-wedge barcode scanner listener.
 * Never interferes with normal typing in inputs, textareas, contentEditable elements,
 * CurrencyInput, search fields, or modal forms.
 */
export function useBarcodeScanner({ enabled, onScan }: UseBarcodeScannerOptions) {
  const bufferRef = useRef<string>('');
  const lastKeyTimeRef = useRef<number>(0);
  const onScanRef = useRef(onScan);
  useEffect(() => {
    onScanRef.current = onScan;
  }, [onScan]);

  useEffect(() => {
    if (!enabled) {
      bufferRef.current = '';
      lastKeyTimeRef.current = 0;
      return;
    }

    let flushTimer: number | null = null;
    const clearFlushTimer = () => {
      if (flushTimer !== null) {
        window.clearTimeout(flushTimer);
        flushTimer = null;
      }
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.ctrlKey || event.altKey || event.metaKey) {
        return;
      }

      if (
        isEditableOrModalElement(event.target as Parameters<typeof isEditableOrModalElement>[0]) ||
        isEditableOrModalElement(document.activeElement)
      ) {
        clearFlushTimer();
        bufferRef.current = '';
        lastKeyTimeRef.current = 0;
        return;
      }

      const now = performance.now();
      if (lastKeyTimeRef.current > 0 && now - lastKeyTimeRef.current > MAX_INTER_KEY_MS) {
        clearFlushTimer();
        bufferRef.current = '';
      }

      if (event.key === 'Enter' || event.key === 'Tab') {
        clearFlushTimer();
        const scanned = bufferRef.current.trim();
        bufferRef.current = '';
        lastKeyTimeRef.current = 0;
        if (scanned.length >= MIN_SCAN_LENGTH) {
          event.preventDefault();
          onScanRef.current(scanned);
        }
        return;
      }

      if (event.key.length === 1) {
        bufferRef.current += event.key;
        lastKeyTimeRef.current = now;
        clearFlushTimer();
        if (bufferRef.current.length >= AUTO_FLUSH_MIN_LENGTH) {
          flushTimer = window.setTimeout(() => {
            const scanned = bufferRef.current.trim();
            bufferRef.current = '';
            lastKeyTimeRef.current = 0;
            flushTimer = null;
            if (scanned.length >= AUTO_FLUSH_MIN_LENGTH) {
              onScanRef.current(scanned);
            }
          }, AUTO_FLUSH_IDLE_MS);
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => {
      clearFlushTimer();
      window.removeEventListener('keydown', handleKeyDown);
      bufferRef.current = '';
      lastKeyTimeRef.current = 0;
    };
  }, [enabled]);
}
