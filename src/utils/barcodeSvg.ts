import JsBarcode from 'jsbarcode';
import type { BarcodeSymbology } from '../types/ipc';

const SVG_NS = 'http://www.w3.org/2000/svg';

function mapSymbologyToJsBarcodeFormat(symbology: BarcodeSymbology): string {
  switch (symbology) {
    case 'EAN13':
      return 'EAN13';
    case 'UPCA':
      return 'UPC';
    case 'EAN8':
      return 'EAN8';
    case 'CODE39':
      return 'CODE39';
    case 'CODE128':
    default:
      return 'CODE128';
  }
}

export interface BarcodeSvgOptions {
  height?: number;
  width?: number;
  fontSize?: number;
  displayValue?: boolean;
}

/**
 * Single renderer-side JsBarcode SVG generation helper.
 * Produces clean, deterministic SVG markup for both live preview and main-process label printing.
 */
export function generateBarcodeSvgMarkup(
  code: string,
  symbology: BarcodeSymbology,
  options: BarcodeSvgOptions = {},
): string {
  const svg = document.createElementNS(SVG_NS, 'svg');
  const format = mapSymbologyToJsBarcodeFormat(symbology);

  JsBarcode(svg, code, {
    format,
    width: options.width ?? 1.6,
    height: options.height ?? 36,
    margin: 2,
    displayValue: options.displayValue ?? true,
    fontSize: options.fontSize ?? 11,
    textMargin: 2,
    background: '#ffffff',
    lineColor: '#000000',
  });

  const serializer = new XMLSerializer();
  return serializer.serializeToString(svg);
}
