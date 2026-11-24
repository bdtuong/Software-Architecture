export type DemoErrorCode =
  | 'QR_INVALID'
  | 'QR_EXPIRED'
  | 'QR_FACTORY_MISMATCH'
  | 'QR_USED'
  | 'REQUEST_REUSED';

export class DemoError extends Error {
  constructor(
    readonly code: DemoErrorCode,
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}
