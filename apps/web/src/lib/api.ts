let currentCsrfToken: string | null = null;

export function setCsrfToken(token: string | null): void {
  currentCsrfToken = token;
}

export function getCsrfToken(): string | null {
  if (currentCsrfToken) return currentCsrfToken;
  if (typeof document !== 'undefined') {
    const match = document.cookie.match(/(?:^|;\s*)studyshelf_csrf=([^;]+)/);
    if (match) return decodeURIComponent(match[1]);
  }
  return null;
}

export class ApiClientError extends Error {
  public readonly status: number;
  public readonly code: string;
  public readonly details?: unknown;

  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export async function apiRequest<T>(
  path: string,
  init: RequestInit = {}
): Promise<T> {
  const method = (init.method || 'GET').toUpperCase();
  const headers = new Headers(init.headers || undefined);

  if (
    init.body &&
    typeof init.body === 'string' &&
    !headers.has('Content-Type')
  ) {
    headers.set('Content-Type', 'application/json');
  }

  const csrf = getCsrfToken();
  if (csrf && method !== 'GET' && method !== 'HEAD') {
    headers.set('X-CSRF-Token', csrf);
  }

  const res = await fetch(path, {
    ...init,
    method,
    headers,
    credentials: 'same-origin',
  });

  if (res.status === 204) {
    return undefined as T;
  }

  const contentType = res.headers.get('content-type') || '';
  if (contentType.includes('application/json')) {
    const data = await res.json();
    if (!res.ok) {
      const errObj = data?.error || {};
      throw new ApiClientError(
        res.status,
        errObj.code || 'API_ERROR',
        errObj.message || `Request failed (${res.status})`,
        errObj.details
      );
    }
    return data as T;
  }

  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new ApiClientError(res.status, 'HTTP_ERROR', text || `Request failed (${res.status})`);
  }

  return (await res.text()) as unknown as T;
}

export function uploadWithProgress<T>(
  path: string,
  formData: FormData,
  onProgress?: (loaded: number, total: number) => void,
  signal?: AbortSignal
): Promise<T> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', path, true);
    xhr.withCredentials = true;

    const csrf = getCsrfToken();
    if (csrf) {
      xhr.setRequestHeader('X-CSRF-Token', csrf);
    }

    if (signal) {
      if (signal.aborted) {
        xhr.abort();
        reject(new DOMException('Upload cancelled', 'AbortError'));
        return;
      }
      signal.addEventListener(
        'abort',
        () => {
          xhr.abort();
          reject(new DOMException('Upload cancelled', 'AbortError'));
        },
        { once: true }
      );
    }

    xhr.upload.onprogress = (ev) => {
      if (ev.lengthComputable && onProgress) {
        onProgress(ev.loaded, ev.total);
      }
    };

    xhr.onload = () => {
      try {
        const json = JSON.parse(xhr.responseText || '{}');
        if (xhr.status >= 200 && xhr.status < 300) {
          resolve(json as T);
        } else {
          const errObj = json?.error || {};
          reject(
            new ApiClientError(
              xhr.status,
              errObj.code || 'UPLOAD_ERROR',
              errObj.message || `Upload failed (${xhr.status})`,
              errObj.details
            )
          );
        }
      } catch {
        reject(new ApiClientError(xhr.status, 'UPLOAD_ERROR', 'Invalid upload response'));
      }
    };

    xhr.onerror = () => {
      reject(new ApiClientError(0, 'NETWORK_ERROR', 'Network error during upload'));
    };

    xhr.send(formData);
  });
}
