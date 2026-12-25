import { z } from 'zod';

export const ErrorCodeSchema = z.enum([
  'VALIDATION_ERROR',
  'CART_EMPTY',
  'UNAUTHORIZED',
  'FORBIDDEN',
  'NOT_FOUND',
  'CONFIRMATION_NOT_FOUND',
  'EMAIL_EXISTS',
  'RESTAURANT_CLOSED',
  'SINGLE_RESTAURANT_CART_CONFLICT',
  'CART_MODIFIED',
  'CONFIRMATION_ALREADY_USED',
  'CONFIRMATION_EXPIRED',
  'ALLERGEN_CONFLICT',
  'DIET_VIOLATION',
  'HIGH_VALUE_RECONFIRM_REQUIRED',
  'ORDER_CANNOT_CANCEL',
  'RATE_LIMITED',
  'OUT_OF_DELIVERY_AREA',
]);

export type ErrorCode = z.infer<typeof ErrorCodeSchema>;

export const ERROR_CODES: Record<ErrorCode, ErrorCode> = {
  VALIDATION_ERROR: 'VALIDATION_ERROR',
  CART_EMPTY: 'CART_EMPTY',
  UNAUTHORIZED: 'UNAUTHORIZED',
  FORBIDDEN: 'FORBIDDEN',
  NOT_FOUND: 'NOT_FOUND',
  CONFIRMATION_NOT_FOUND: 'CONFIRMATION_NOT_FOUND',
  EMAIL_EXISTS: 'EMAIL_EXISTS',
  RESTAURANT_CLOSED: 'RESTAURANT_CLOSED',
  SINGLE_RESTAURANT_CART_CONFLICT: 'SINGLE_RESTAURANT_CART_CONFLICT',
  CART_MODIFIED: 'CART_MODIFIED',
  CONFIRMATION_ALREADY_USED: 'CONFIRMATION_ALREADY_USED',
  CONFIRMATION_EXPIRED: 'CONFIRMATION_EXPIRED',
  ALLERGEN_CONFLICT: 'ALLERGEN_CONFLICT',
  DIET_VIOLATION: 'DIET_VIOLATION',
  HIGH_VALUE_RECONFIRM_REQUIRED: 'HIGH_VALUE_RECONFIRM_REQUIRED',
  ORDER_CANNOT_CANCEL: 'ORDER_CANNOT_CANCEL',
  RATE_LIMITED: 'RATE_LIMITED',
  OUT_OF_DELIVERY_AREA: 'OUT_OF_DELIVERY_AREA',
};

export const ERROR_HTTP_STATUS: Record<ErrorCode, number> = {
  VALIDATION_ERROR: 400,
  CART_EMPTY: 400,
  UNAUTHORIZED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  CONFIRMATION_NOT_FOUND: 404,
  EMAIL_EXISTS: 409,
  RESTAURANT_CLOSED: 409,
  SINGLE_RESTAURANT_CART_CONFLICT: 409,
  CART_MODIFIED: 409,
  CONFIRMATION_ALREADY_USED: 409,
  CONFIRMATION_EXPIRED: 410,
  ALLERGEN_CONFLICT: 422,
  DIET_VIOLATION: 422,
  HIGH_VALUE_RECONFIRM_REQUIRED: 428,
  ORDER_CANNOT_CANCEL: 409,
  RATE_LIMITED: 429,
  OUT_OF_DELIVERY_AREA: 409,
};

export const ErrorResponseSchema = z.object({
  error: z.object({
    code: ErrorCodeSchema,
    message: z.string(),
    details: z.record(z.unknown()).optional(),
  }),
});

export type ErrorResponse = z.infer<typeof ErrorResponseSchema>;

export class AppError extends Error {
  public readonly code: ErrorCode;
  public readonly status: number;
  public readonly details?: Record<string, unknown>;

  constructor(
    code: ErrorCode,
    message: string,
    details?: Record<string, unknown>,
    statusOverride?: number,
  ) {
    super(message);
    this.name = 'AppError';
    this.code = code;
    this.status = statusOverride ?? ERROR_HTTP_STATUS[code];
    this.details = details;
  }

  toJSON(): ErrorResponse {
    return {
      error: {
        code: this.code,
        message: this.message,
        ...(this.details ? { details: this.details } : {}),
      },
    };
  }
}
