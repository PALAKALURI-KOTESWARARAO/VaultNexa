export type UserRole = 'user' | 'admin';
export type SharePermission = 'view' | 'download';

export interface User {
  id: string;
  email: string;
  name: string;
  role: UserRole;
  hasAvatar?: boolean;
  createdAt: string;
}

export interface DocumentItem {
  id: string;
  ownerId: string;
  ownerEmail: string;
  ownerName: string;
  title: string;
  originalFilename: string;
  mimeType: string;
  sizeBytes: number;
  sha256Hash: string;
  createdAt: string;
  activeShareCount?: number;
  messageCount?: number;
  myPermission: 'owner' | SharePermission;
  shareToken?: string;
}

export interface Colleague {
  id: string;
  name: string;
  email: string;
}

export interface DocumentMessage {
  seq: string;
  id: string;
  documentId: string;
  senderId: string;
  senderName: string;
  senderEmail: string;
  isOwner: boolean;
  body: string;
  createdAt: string;
}

export interface DocumentShare {
  id: string;
  documentId: string;
  sharedWithUserId: string;
  sharedWithEmail: string;
  sharedWithName: string;
  permission: SharePermission;
  shareToken: string;
  createdAt: string;
}

export interface AuditLogEntry {
  seq: string;
  id: string;
  actor_id: string | null;
  actor_email: string;
  action: string;
  document_id: string | null;
  document_title: string | null;
  target_user_id: string | null;
  target_email: string | null;
  details: Record<string, unknown>;
  prev_hash: string;
  entry_hash: string;
  created_at: string;
}

export interface AuditVerification {
  valid: boolean;
  totalEntries: number;
  brokenAtSeq: number | null;
  reason?: string;
}

export class ApiError extends Error {
  public readonly status: number;
  public readonly code: string;

  constructor(status: number, message: string, code = 'API_ERROR') {
    super(message);
    this.status = status;
    this.code = code;
  }
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    credentials: 'include',
    headers: {
      ...(init?.body instanceof FormData ? {} : { 'Content-Type': 'application/json' }),
      ...(init?.headers ?? {}),
    },
  });

  const data = (await res.json().catch(() => ({}))) as {
    error?: string;
    code?: string;
  };

  if (!res.ok) {
    throw new ApiError(res.status, data.error ?? 'Request failed', data.code);
  }
  return data as T;
}

export const api = {
  me: () => requestJson<{ user: User }>('/api/auth/me'),
  login: (body: { email: string; password: string }) =>
    requestJson<{ user: User }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  register: (body: { email: string; name: string; password: string }) =>
    requestJson<{ user: User }>('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  forgotPassword: (email: string) =>
    requestJson<{ ok: boolean; message: string; devResetPath?: string }>(
      '/api/auth/forgot-password',
      {
        method: 'POST',
        body: JSON.stringify({ email }),
      }
    ),
  resetPassword: (body: { token: string; password: string }) =>
    requestJson<{ ok: boolean; message: string }>('/api/auth/reset-password', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  updateProfile: (name: string) =>
    requestJson<{ user: User }>('/api/auth/profile', {
      method: 'PATCH',
      body: JSON.stringify({ name }),
    }),
  uploadAvatar: (file: File) => {
    const fd = new FormData();
    fd.append('avatar', file);
    return requestJson<{ user: User }>('/api/auth/profile/avatar', {
      method: 'POST',
      body: fd,
    });
  },
  removeAvatar: () =>
    requestJson<{ user: User }>('/api/auth/profile/avatar', { method: 'DELETE' }),
  logout: () => requestJson<{ ok: boolean }>('/api/auth/logout', { method: 'POST' }),

  listOwned: () => requestJson<{ documents: DocumentItem[] }>('/api/documents/owned'),
  listShared: () => requestJson<{ documents: DocumentItem[] }>('/api/documents/shared'),
  uploadDocument: (formData: FormData) =>
    requestJson<{ document: DocumentItem }>('/api/documents', {
      method: 'POST',
      body: formData,
    }),
  uploadDocumentWithProgress: (
    formData: FormData,
    onProgress?: (percent: number) => void
  ): Promise<{ document: DocumentItem }> =>
    new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', '/api/documents');
      xhr.withCredentials = true;

      xhr.upload.onprogress = (event) => {
        if (event.lengthComputable && onProgress) {
          onProgress(Math.min(99, Math.round((event.loaded / event.total) * 100)));
        }
      };

      xhr.onload = () => {
        try {
          const data = JSON.parse(xhr.responseText || '{}') as {
            document?: DocumentItem;
            error?: string;
            code?: string;
          };
          if (xhr.status >= 200 && xhr.status < 300 && data.document) {
            onProgress?.(100);
            resolve({ document: data.document });
          } else {
            reject(new ApiError(xhr.status, data.error ?? 'Upload failed', data.code));
          }
        } catch {
          reject(new ApiError(xhr.status || 500, 'Invalid server response'));
        }
      };

      xhr.onerror = () => {
        reject(new ApiError(0, 'Network error during upload'));
      };

      xhr.send(formData);
    }),
  getDocument: (id: string) =>
    requestJson<{
      document: DocumentItem;
      shares?: DocumentShare[];
      canManage: boolean;
    }>(`/api/documents/${encodeURIComponent(id)}`),
  shareDocument: (id: string, body: { email: string; permission: SharePermission }) =>
    requestJson<{ share: DocumentShare }>(`/api/documents/${encodeURIComponent(id)}/shares`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  revokeShare: (id: string, targetUserId: string) =>
    requestJson<{ ok: boolean }>(
      `/api/documents/${encodeURIComponent(id)}/shares/${encodeURIComponent(targetUserId)}`,
      { method: 'DELETE' }
    ),
  deleteDocument: (id: string) =>
    requestJson<{ ok: boolean }>(`/api/documents/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  getDocumentAudit: (id: string) =>
    requestJson<{ logs: AuditLogEntry[]; verification: AuditVerification }>(
      `/api/audit/documents/${encodeURIComponent(id)}`
    ),
  getMyDocumentsAudit: () =>
    requestJson<{ logs: AuditLogEntry[]; verification: AuditVerification }>(
      '/api/audit/my-documents'
    ),
  getGlobalAudit: () =>
    requestJson<{ logs: AuditLogEntry[]; verification: AuditVerification }>('/api/audit'),
  getShareTokenMeta: (token: string) =>
    requestJson<{ document: DocumentItem }>(
      `/api/documents/shared-token/${encodeURIComponent(token)}`
    ),

  searchColleagues: (q = '') =>
    requestJson<{ colleagues: Colleague[] }>(
      `/api/auth/colleagues?q=${encodeURIComponent(q)}`
    ),
  listMessages: (id: string, options?: { limit?: number; beforeSeq?: string }) => {
    const params = new URLSearchParams();
    if (options?.limit) params.set('limit', String(options.limit));
    if (options?.beforeSeq) params.set('beforeSeq', options.beforeSeq);
    const qs = params.toString();
    return requestJson<{
      messages: DocumentMessage[];
      hasMore: boolean;
      totalCount: number;
    }>(`/api/documents/${encodeURIComponent(id)}/messages${qs ? `?${qs}` : ''}`);
  },
  sendMessage: (id: string, body: string) =>
    requestJson<{ message: DocumentMessage }>(
      `/api/documents/${encodeURIComponent(id)}/messages`,
      {
        method: 'POST',
        body: JSON.stringify({ body }),
      }
    ),
};
