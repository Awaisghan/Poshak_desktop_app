import { useEffect, useRef } from 'react';

const MAX_INTER_KEY_MS = 50;
const MIN_SCAN_LENGTH = 4;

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

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.ctrlKey || event.altKey || event.metaKey) {
        return;
      }

      if (
        isEditableOrModalElement(event.target as Parameters<typeof isEditableOrModalElement>[0]) ||
        isEditableOrModalElement(document.activeElement)
      ) {
        bufferRef.current = '';
        lastKeyTimeRef.current = 0;
        return;
      }

      const now = performance.now();
      if (lastKeyTimeRef.current > 0 && now - lastKeyTimeRef.current > MAX_INTER_KEY_MS) {
        bufferRef.current = '';
      }

      if (event.key === 'Enter' || event.key === 'Tab') {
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
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      bufferRef.current = '';
      lastKeyTimeRef.current = 0;
    };
  }, [enabled]);
}
