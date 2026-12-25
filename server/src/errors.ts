export type ErrorCode =
  | 'UNAUTHORIZED' | 'FORBIDDEN' | 'APPROVAL_PENDING' | 'APPROVAL_DECLINED' | 'INVALID_INPUT' | 'NOT_FOUND' | 'CONFLICT' | 'RATE_LIMITED'
  | 'ALLERGEN_BLOCKED' | 'DIET_BLOCKED' | 'RESTAURANT_CLOSED' | 'OUT_OF_DELIVERY_AREA'
  | 'DIFFERENT_RESTAURANT' | 'EMPTY_CART' | 'OVER_LIMIT'
  | 'CONFIRMATION_INVALID' | 'CONFIRMATION_EXPIRED' | 'CONFIRMATION_USED' | 'CART_CHANGED'
  | 'LIMIT_NEEDS_USER' | 'SECOND_CONFIRMATION_REQUIRED' | 'NOT_CANCELLABLE' | 'USER_CONSENT_REQUIRED';

const HTTP: Partial<Record<ErrorCode, number>> = {
  UNAUTHORIZED: 401, FORBIDDEN: 403, INVALID_INPUT: 400, NOT_FOUND: 404, CONFLICT: 409, RATE_LIMITED: 429,
};

/** An expected, explainable refusal. Both the REST and the MCP layer render these; anything else is a bug. */
export class TwiggyError extends Error {
  code: ErrorCode;
  details: Record<string, unknown>;
  constructor(code: ErrorCode, message: string, details: Record<string, unknown> = {}) {
    super(message);
    this.name = 'TwiggyError';
    this.code = code;
    this.details = details;
  }
  get status() { return HTTP[this.code] ?? 422; }
  toJSON() { return { error: { code: this.code, message: this.message, ...this.details } }; }
}
