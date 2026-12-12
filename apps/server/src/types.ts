// Types shared across the server.

export type Role = 'cashier' | 'supervisor' | 'admin';

// The logged-in user, as attached to each request by requireAuth
export interface SessionUser {
  id: number;
  name: string;
  username: string;
  role: Role;
}

export interface CashierRow extends SessionUser {
  pin: string;
  is_active: number;
  created_at: string;
}

// Expected problems (bad input, no stock…) are thrown as this shape and
// turned into a JSON response by the error handler in app.ts.
export interface HttpError {
  status: number;
  error: string;
  [extra: string]: unknown;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: SessionUser;
      token?: string;
    }
  }
}
