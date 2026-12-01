export class HttpError extends Error {
  status: number;
  /** Optional machine-readable code returned next to `error` (e.g. KYC_REQUIRED). */
  code?: string;

  constructor(status: number, message: string, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}
