export class HttpError extends Error {
  constructor(public readonly status: number, public readonly code: string, message: string) { super(message); }
}
export interface SavedResponse { status: number; body: Buffer; contentType: string }
export function jsonResponse(status: number, body: unknown): SavedResponse {
  return { status, body: Buffer.from(JSON.stringify(body)), contentType: 'application/json; charset=utf-8' };
}
