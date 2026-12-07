import {
  API_ROUTES,
  type ErrorCode,
  ErrorEnvelopeSchema,
  RateLimitedErrorDetailsSchema,
  type RouteBodyInput,
  type RouteContract,
  type RouteName,
  type RouteParams,
  type RouteQueryInput,
  type RouteResponse,
  buildPath,
} from '@kb/shared';

/** A failed API call. `status` is 0 when the server could not be reached at all. */
export class ApiError extends Error {
  readonly code: ErrorCode;
  readonly status: number;
  readonly details: unknown;

  constructor(code: ErrorCode, message: string, status: number, details?: unknown) {
    super(message);
    this.name = 'ApiError';
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

export interface RequestParts<N extends RouteName> {
  params?: RouteParams<N>;
  query?: RouteQueryInput<N>;
  body?: RouteBodyInput<N>;
}

type Transport = (url: string, init: RequestInit) => Promise<Response>;

let transport: Transport = (url, init) => fetch(url, init);

/** Mock mode swaps the network for an in-memory server; everything above it stays the same. */
export function setTransport(next: Transport): void {
  transport = next;
}

function toQueryString(query: object | undefined): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(query ?? {})) {
    if (value !== undefined && value !== '') search.set(key, String(value));
  }
  const text = search.toString();
  return text ? `?${text}` : '';
}

function toApiError(response: Response, payload: unknown): ApiError {
  const envelope = ErrorEnvelopeSchema.safeParse(payload);
  if (envelope.success) {
    const { code, message, details } = envelope.data.error;
    return new ApiError(code, message, response.status, details);
  }
  return new ApiError('INTERNAL', `Request failed (HTTP ${response.status})`, response.status);
}

/** Calls one route of the shared contract and validates the response against its schema. */
export async function apiRequest<N extends RouteName>(
  name: N,
  parts: RequestParts<N> = {},
): Promise<RouteResponse<N>> {
  const route: RouteContract = API_ROUTES[name];
  const url = buildPath(route.path, parts.params) + toQueryString(parts.query);
  const init: RequestInit = { method: route.method };
  if (parts.body !== undefined) {
    init.headers = { 'content-type': 'application/json' };
    init.body = JSON.stringify(parts.body);
  }

  let response: Response;
  try {
    response = await transport(url, init);
  } catch {
    throw new ApiError('INTERNAL', "Can't reach the server. Check that the API is running.", 0);
  }
  const payload: unknown = await response.json().catch(() => undefined);
  if (!response.ok) throw toApiError(response, payload);

  const parsed = route.response.safeParse(payload);
  if (!parsed.success) {
    console.warn(`Unexpected response from ${route.method} ${route.path}`, parsed.error.issues);
    throw new ApiError('INTERNAL', 'The server sent an unexpected response.', response.status);
  }
  return parsed.data as RouteResponse<N>;
}

export function retryAfterSeconds(error: ApiError): number {
  const details = RateLimitedErrorDetailsSchema.safeParse(error.details);
  return details.success ? details.data.retryAfterSeconds : 60;
}
