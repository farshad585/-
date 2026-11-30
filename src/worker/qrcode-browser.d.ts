declare module 'qrcode/lib/browser' {
  const QRCodeBrowser: {
    toString(
      text: string,
      options?: {
        type?: 'svg' | 'utf8' | 'terminal';
        errorCorrectionLevel?: 'L' | 'M' | 'Q' | 'H';
        margin?: number;
        width?: number;
      }
    ): Promise<string>;
  };
  export default QRCodeBrowser;
}
