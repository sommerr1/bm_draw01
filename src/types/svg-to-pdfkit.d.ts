declare module 'svg-to-pdfkit' {
  import PDFKit from 'pdfkit';

  interface SVGtoPDFOptions {
    width?: number;
    height?: number;
    preserveAspectRatio?: string;
    useCSS?: boolean;
    fontCallback?: (family: string, bold: boolean, italic: boolean, fontOptions: unknown) => string;
    assumePt?: boolean;
    precision?: number;
  }

  function SVGtoPDF(
    doc: PDFKit.PDFDocument,
    svg: string | SVGElement,
    x?: number,
    y?: number,
    options?: SVGtoPDFOptions,
  ): void;

  export = SVGtoPDF;
}
