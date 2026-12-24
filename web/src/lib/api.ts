export const API_BASE = import.meta.env.VITE_API_URL ?? '';

export interface HealthResponse {
  ok: boolean;
  service: string;
  version: string;
  database: 'connected' | 'disconnected';
  uptimeSeconds: number;
  timestamp: string;
}

export async function fetchHealth(): Promise<HealthResponse> {
  const res = await fetch(`${API_BASE}/api/health`);
  if (!res.ok) {
    throw new Error(`Health check failed (${res.status})`);
  }
  return res.json() as Promise<HealthResponse>;
}

export class ApiError extends Error {
  constructor(public status: number, message: string) { super(message); }
}
export async function request<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
  let res: Response
  try {
    res = await fetch(API_BASE + '/api/' + path, {
      credentials: 'include', method, headers: method === 'GET' ? {} : { 'Content-Type': 'application/json', 'X-Refill-Request': '1' },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
  } catch { throw new ApiError(0, 'Cannot reach the API. Check your connection and try again.') }
  if (res.status === 204) return undefined as T
  const result = await res.json().catch(() => null)
  if (!res.ok || (!result && !res.headers.get('content-type')?.includes('application/json'))) {
    throw new ApiError(res.status, result?.error || 'The API is unavailable. Try again later.')
  }
  return result as T
}
