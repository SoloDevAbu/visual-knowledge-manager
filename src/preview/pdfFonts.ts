// PDF.js resolves the standard faces against installed system fonts. Symbol
// and Dingbats require PDFium's bundled data even with system fonts enabled.
export const localFonts = {
  useSystemFonts: true,
  useWorkerFetch: false,
  standardFontDataUrl: new URL(
    import.meta.env.DEV
      ? "/node_modules/pdfjs-dist/standard_fonts/"
      : "/pdf-fonts/",
    document.baseURI,
  ).href,
};
