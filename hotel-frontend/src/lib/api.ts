import type { KnowledgeEntry, KnowledgeManagementData } from './knowledge';
import type { OccupancySummary } from './useOccupancy';
import type { ShiftHandover, HandoverInput } from './shiftHandover';
export type DepartmentHours = { enabled: boolean; start: string; end: string; days: number[] };
export type TechnicalRouting = { remote_batteries: string; lamp_check: string; tv_help: string; wifi_help: string; departmentHours: Record<'Housekeeping' | 'Maintenance', DepartmentHours> };
import type { WelcomeConfig, WelcomeData } from './guestMessaging';
import type { MessagingData, MessagingConfig, MessagingInvite, MessagingReservation, CheckinAutomationData } from './guestMessaging';
import type { GuestHandoff } from './useGuestHandoffs';
import type { OperationalBlocker } from '@/components/OperationalBlockers';
import type { ReadyRoom } from './useReadiness';
import type { Task, MaintenanceData, MaintenanceWorker, LostFoundInput, LostFoundItem, LostFoundList } from "./types";

const isLocalBrowser = typeof window !== 'undefined' && (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1');
export const API_BASE_URL = isLocalBrowser
  ? (import.meta.env.VITE_API_LOCAL_URL || 'http://localhost:5000/api')
  : (import.meta.env.VITE_API_BASE_URL || 'http://localhost:5000/api');

async function getOrRefreshToken(): Promise<string | null> {
  if (typeof localStorage === 'undefined') return null;
  return localStorage.getItem('token');
}

function expireSession() {
  if (typeof window === 'undefined') return;
  localStorage.removeItem('token');
  localStorage.removeItem('hotelogx.session.v1');
  localStorage.removeItem('hotelogx.user.v1');
  window.dispatchEvent(new Event('hotelogx:session-expired'));
}

async function request<T>(endpoint: string, options: RequestInit = {}, isRetry = false): Promise<T | null> {
  const strict = endpoint.startsWith('/knowledge') || endpoint.startsWith('/auth/access-management') || endpoint === '/auth/request-access' || endpoint.startsWith('/pms/guest-welcomes') || endpoint.startsWith('/pms/guest-messaging') || endpoint.startsWith('/shift-handovers') || endpoint === '/upsells/report' || endpoint.startsWith('/guest-handoffs') || (endpoint.startsWith('/conversations/') && (endpoint.endsWith('/resolve') || endpoint.endsWith('/takeover') || endpoint.endsWith('/reply'))) || endpoint.startsWith('/operational-blockers') || endpoint.startsWith('/room-readiness') || endpoint.startsWith('/maintenance-operations') || endpoint.startsWith('/lost-found') || endpoint.startsWith('/operations') || endpoint.startsWith('/pms/upsells') || endpoint.startsWith('/pms/requests') || endpoint.startsWith('/reports') || endpoint.startsWith('/whatsapp/') || endpoint === '/email/test-connection' || endpoint === '/email/disconnect' || endpoint === '/auth/login' || endpoint === '/auth/register' ||
    endpoint.startsWith('/email/oauth/google?') || endpoint.startsWith('/email/oauth/microsoft?') || (endpoint === '/onboarding/profile' && options.method === 'POST');
  const publicAuth = endpoint === '/auth/request-access' || endpoint === '/auth/login' || endpoint === '/auth/register';
  try {
    const url = `${API_BASE_URL}${endpoint}`;
    const isFormData = typeof FormData !== 'undefined' && options.body instanceof FormData;
    const headers: Record<string, string> = {
      ...(isFormData ? {} : { 'Content-Type': 'application/json' }),
      ...((options.headers as Record<string, string>) || {}),
    };

    if (typeof localStorage !== 'undefined' && !headers['Authorization'] && !endpoint.startsWith('/auth/login') && !endpoint.startsWith('/auth/refresh')) {
      const token = await getOrRefreshToken();
      if (token) {
        headers['Authorization'] = `Bearer ${token}`;
      }
    }

    if (strict && !publicAuth && !headers['Authorization']) {
      expireSession();
      throw new Error('Please sign in to your hotel manager account before saving or connecting email.');
    }
    const res = await fetch(url, {
      ...options,
      headers,
    });

    if (res.status === 401 && !isRetry && !publicAuth && !endpoint.startsWith('/auth/login') && !endpoint.startsWith('/auth/refresh')) {
      const currentToken = typeof localStorage !== 'undefined' ? localStorage.getItem('token') : null;
      const sentToken = headers['Authorization']?.replace(/^Bearer /, '') || null;
      if (currentToken && currentToken === sentToken) {
        try {
          if (localStorage.getItem('hotelogx.authProvider') === 'netlify') {
            const fresh = await (await import('./identity')).exchangeIdentitySession();
            if ([currentToken, fresh.token].includes(localStorage.getItem('token') || '')) {
              localStorage.setItem('token', fresh.token);
              return request<T>(endpoint, { ...options, headers: { ...headers, Authorization: `Bearer ${fresh.token}` } }, true);
            }
            throw new Error('The signed-in account changed.');
          }
          const refreshRes = await fetch(`${API_BASE_URL}/auth/refresh`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${currentToken}` },
            body: JSON.stringify({ token: currentToken }),
          });
          if (refreshRes.ok) {
            const json = await refreshRes.json();
            const freshToken = json?.data?.token || json?.token;
            if (freshToken && localStorage.getItem('token') === currentToken) {
              localStorage.setItem('token', freshToken);
              return request<T>(
                endpoint,
                {
                  ...options,
                  headers: {
                    ...headers,
                    Authorization: `Bearer ${freshToken}`,
                  },
                },
                true,
              );
            }
          }
        } catch { }
      }
      if (typeof localStorage !== 'undefined') {
        if (currentToken === sentToken && localStorage.getItem('token') === currentToken) expireSession();
      }
    }

    if (!res.ok) {
      if (res.status === 401) {
        if (typeof localStorage !== 'undefined') {
          if (!publicAuth && headers['Authorization'] === `Bearer ${localStorage.getItem('token')}`) expireSession();
        }
      } else {
        console.warn(`API request to ${endpoint} returned status ${res.status}`);
      }
      if (strict) {
        const failure = await res.json().catch(() => null);
        throw new Error(res.status === 401 && !publicAuth
          ? 'Your session has expired. Please sign in again.'
          : failure?.message || `Request failed (${res.status}). Please try again.`);
      }
      return null;
    }

    const json = await res.json();
    return json.data !== undefined ? json.data : json;
  } catch (err) {
    if (strict) throw err;
    console.warn(`API request to ${endpoint} failed (backend might be offline, using local store):`, err);
    return null;
  }
}

async function invitationRequest<T>(path: string, body: unknown): Promise<T> {
  const token = await getOrRefreshToken();
  const response = await fetch(`${API_BASE_URL}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
  });
  const result = await response.json().catch(() => null);
  if (!response.ok || !result?.success) throw new Error(result?.message || 'Invitation failed. Please sign in again or check the hotel mailbox.');
  return result.data;
}

export const api = {
  getTechnicalRouting: () => request<TechnicalRouting>('/tasks/routing'),
  saveTechnicalRouting: (data: Partial<TechnicalRouting>) => request<TechnicalRouting>('/tasks/routing', { method: 'PUT', body: JSON.stringify(data) }),
  transferTechnicalTask: (id: string, version: number, note: string) => request<import('./types').Task>(`/tasks/${encodeURIComponent(id)}/maintenance`, { method: 'POST', body: JSON.stringify({ version, note }) }),
  getAccessManagementPermission: () => request<{ allowed: boolean }>('/auth/access-management/permission'),
  getAccessManagement: () => request<any>('/auth/access-management'),
  approveHotelAccess: (input: { email: string; name: string; hotelName: string; hotelId?: string; linkExistingUser: boolean }) => request<any>('/auth/access-management/approve', { method: 'POST', body: JSON.stringify({ ...input, confirmed: true }) }),
  sendHotelInvitation: (id: string) => request<any>(`/auth/access-management/invitations/${encodeURIComponent(id)}/send`, { method: 'POST', body: JSON.stringify({ confirmed: true }) }),
  notifyAccessRequest: (id: string) => request<any>(`/auth/access-management/requests/${encodeURIComponent(id)}/notify`, { method: 'POST' }),
  rejectAccessRequest: (id: string) => request<any>(`/auth/access-management/requests/${encodeURIComponent(id)}/reject`, { method: 'POST' }),

  getGuestWelcomes: () => request<WelcomeData>('/pms/guest-welcomes'),
  saveWelcomeConfig: (input: WelcomeConfig & { senderResponsibilityConfirmed: boolean }) => request('/pms/guest-welcomes/config', { method: 'PUT', body: JSON.stringify(input) }),
  recordWelcomeSent: (reservationId: string, stage: string) => request('/pms/guest-welcomes/record-external', { method: 'POST', body: JSON.stringify({ reservationId, stage, sentConfirmed: true }) }),
  confirmGuestContact: (reservationId: string, channel: string, contact: string) => request('/pms/guest-welcomes/verify-contact', { method: 'POST', body: JSON.stringify({ reservationId, channel, contact, identityAndContactConfirmed: true }) }),
  revokeGuestContact: (id: string) => request(`/pms/guest-welcomes/contacts/${encodeURIComponent(id)}/revoke`, { method: 'POST' }),
  getCheckinAutomation: () => request<CheckinAutomationData>('/pms/guest-messaging/automation'),
  saveCheckinAutomation: (input: Omit<CheckinAutomationData, 'jobs'> & { guestContactsConfirmed: boolean }) => request<{ success: boolean }>('/pms/guest-messaging/automation', { method: 'PUT', body: JSON.stringify(input) }),
  reviewCheckinInvitation: (id: string, action: string) => request<{ success: boolean }>(`/pms/guest-messaging/automation/review/${encodeURIComponent(id)}`, { method: 'POST', body: JSON.stringify({ action }) }),
  getGuestMessaging: () => request<MessagingData>('/pms/guest-messaging'),
  findMessagingReservations: (q: string) => request<MessagingReservation[]>(`/pms/guest-messaging/reservations?q=${encodeURIComponent(q)}`),
  inviteGuestMessaging: (input: { reservationId: string; channel: string; contact: string; contactConfirmed: boolean }) => request<MessagingInvite>('/pms/guest-messaging/invitations', { method: 'POST', body: JSON.stringify(input) }),
  revokeGuestMessaging: (id: string) => request<MessagingInvite>(`/pms/guest-messaging/invitations/${encodeURIComponent(id)}/revoke`, { method: 'POST' }),
  saveGuestMessagingConfig: (config: MessagingConfig) => request<MessagingConfig>('/pms/guest-messaging/config', { method: 'PUT', body: JSON.stringify(config) }),
  getMaintenance: () => request<MaintenanceData>('/maintenance-operations'),
  saveMaintenanceWorker: (id: string | undefined, data: Omit<MaintenanceWorker, 'id'>) => request<MaintenanceWorker>(`/maintenance-operations/workers${id ? `/${encodeURIComponent(id)}` : ''}`, { method: id ? 'PATCH' : 'POST', body: JSON.stringify(data) }),
  saveMaintenanceConfig: (data: { templateName: string; templateLanguage: string }) => request('/maintenance-operations/config', { method: 'PUT', body: JSON.stringify(data) }),
  assignMaintenance: (data: { workerId: string; work: { kind: string; id: string; version: number }[]; requestKey: string }) => request<{ deliveryStatus: string; lastError?: string }>('/maintenance-operations/assignments', { method: 'POST', body: JSON.stringify(data) }),
  updateMaintenance: (kind: string, id: string, data: { status: string; version: number; note?: string }) => request(`/maintenance-operations/work/${encodeURIComponent(kind)}/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(data) }),
  getLostFound: (query = '', page = 1) => request<LostFoundList>(`/lost-found?q=${encodeURIComponent(query)}&page=${page}`),
  createLostFound: (data: LostFoundInput) => request<LostFoundItem>('/lost-found', { method: 'POST', body: JSON.stringify(data) }),
  updateLostFound: (id: string, data: LostFoundInput & { version: number }) => request<LostFoundItem>(`/lost-found/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(data) }),
  getReservationRequests: (id: string) => request<any>(`/pms/requests/${encodeURIComponent(id)}`),
  checkReservationOrigin: (id: string) => request<any>(`/pms/requests/${encodeURIComponent(id)}/origin`, { method: 'POST' }),
  reviewReservationRequest: (id: string, data: unknown) => request<any>(`/pms/requests/${encodeURIComponent(id)}/review`, { method: 'POST', body: JSON.stringify(data) }),
  getPmsUpsells: (conversationId?: string) => request<any>(`/pms/upsells${conversationId ? `?conversationId=${encodeURIComponent(conversationId)}` : ''}`),
  getUpsellAutomation: () => request<any>('/pms/upsells/automation'),
  saveUpsellAutomation: (data: unknown) => request<any>('/pms/upsells/automation', { method: 'PUT', body: JSON.stringify(data) }),
  getUpsellRecommendations: (id: string) => request<any[]>(`/pms/upsells/recommendations/${encodeURIComponent(id)}`),
  sendUpsellRecommendation: (id: string, productId: string, channel: string) => request<any>(`/pms/upsells/recommendations/${encodeURIComponent(id)}/send`, { method: 'POST', body: JSON.stringify({ productId, channel }) }),
  recordStaffUpsell: (id: string, productId: string, note: string) => request<any>(`/pms/upsells/recommendations/${encodeURIComponent(id)}/record`, { method: 'POST', body: JSON.stringify({ productId, note }) }),
  getBookingConfig: () => request<any>('/pms/bookings/config'),
  disableBookings: () => request<any>('/pms/bookings/disable', { method: 'POST' }),
  getBookingServices: () => request<any>('/pms/bookings/services'),
  getBookingCatalog: (serviceId: string) => request<any>(`/pms/bookings/catalog?serviceId=${encodeURIComponent(serviceId)}`),
  saveBookingConfig: (data: unknown) => request<any>('/pms/bookings/config', { method: 'PUT', body: JSON.stringify(data) }),
  getBookingOffers: (conversationId: string) => request<any[]>(`/pms/bookings/offers?conversationId=${encodeURIComponent(conversationId)}`),
  bookingAction: (id: string, action: 'approve' | 'reject' | 'payment-follow-up', data: unknown = {}) => request<any>(`/pms/bookings/offers/${encodeURIComponent(id)}/${action}`, { method: 'POST', body: JSON.stringify(data) }),
  searchPmsProducts: (q: string) => request<any>(`/pms/upsells/products/search?q=${encodeURIComponent(q)}`),
  bindPmsConversation: (id: string, reservationId: string) => request<any>(`/pms/upsells/bindings/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify({ reservationId, identityVerified: true }) }),
  savePmsProduct: (id: string, data: unknown) => request<any>(`/pms/upsells/products/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify(data) }),
  approvePmsOffer: (id: string, note: string) => request<any>(`/pms/upsells/offers/${encodeURIComponent(id)}/approve`, { method: 'POST', body: JSON.stringify({ note }) }),
  rejectPmsOffer: (id: string) => request<any>(`/pms/upsells/offers/${encodeURIComponent(id)}/reject`, { method: 'POST' }),
  // Rooms
  getRooms: () => request<any[]>('/rooms'),
  updateRoomStatus: (number: string, status: string, cleaner?: string, note?: string) =>
    request(`/rooms/${number}/status`, {
      method: 'PATCH',
      body: JSON.stringify({ status, cleaner, note }),
    }),

  // Tasks
  getTasks: () => request<any[]>('/tasks'),
  createTask: (data: any) =>
    request('/tasks', {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  updateTaskStatus: (id: string, status: string, note?: string, via?: string, assignee?: string, reportContentHash?: string) =>
    request(`/tasks/${id}/status`, {
      method: 'PATCH',
      body: JSON.stringify({ status, note, via, reportContentHash, ...(assignee !== undefined ? { assignee } : {}) }),
    }),

  // Issues / Maintenance
  getIssues: () => request<any[]>('/issues'),
  createIssue: (data: any) =>
    request('/issues', {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  updateIssueStatus: (id: string, status: string, note?: string, via?: string) =>
    request(`/issues/${id}/status`, {
      method: 'PATCH',
      body: JSON.stringify({ status, note, via }),
    }),
  assignIssue: (id: string, assignee: string) =>
    request(`/issues/${id}/assign`, {
      method: 'PATCH',
      body: JSON.stringify({ assignee }),
    }),

  // Auth
  login: (credentials: { email?: string; password?: string; userId?: string }) =>
    request<{ token: string; user: any }>('/auth/login', {
      method: 'POST',
      body: JSON.stringify(credentials),
    }),
  requestAccess: (data: { name: string; hotelName: string; email: string }) =>
    request<{ received: boolean }>('/auth/request-access', { method: 'POST', body: JSON.stringify(data) }),
  getMe: () => request<any>('/auth/me'),

  connectPms: (provider: string, propertyId: string, clientToken?: string) =>
    request<any>('/pms/connect', {
      method: 'POST',
      body: JSON.stringify({ provider, propertyId, clientToken }),
    }),
  disconnectPms: () =>
    request<any>('/pms/disconnect', {
      method: 'POST',
    }),
  getPmsStatus: () => request<any>('/pms/status'),
  syncPms: () =>
    request<any>('/pms/sync', {
      method: 'POST',
    }),
  getPmsRooms: () => request<any[]>('/pms/rooms'),
  getPmsReservations: () => request<any[]>('/pms/reservations'),
  checkAvailability: (params?: { checkIn?: string; checkOut?: string }) =>
    request<any>(`/pms/availability${params ? `?${new URLSearchParams(params as any).toString()}` : ''}`),


  // Conversations / Chat
  markConversationRead: (id: string, lastMessageId: string) => request<{ unread: number }>(`/conversations/${id}/read`, { method: 'POST', body: JSON.stringify({ lastMessageId }) }),
  getShiftHandovers: (date: string) => request<ShiftHandover[]>(`/shift-handovers?date=${encodeURIComponent(date)}`),
  createShiftHandover: (input: HandoverInput) => request<ShiftHandover>('/shift-handovers', { method: 'POST', body: JSON.stringify(input) }),
  updateShiftHandover: (id: string, input: { version: number; action: string; note: string }) => request<{ id: string }>(`/shift-handovers/${id}`, { method: 'PATCH', body: JSON.stringify(input) }),
  getConversations: () => request<any[]>('/conversations'),
  getConversationById: (id: string) => request<any>(`/conversations/${id}`),
  sendReply: (id: string, body: string, staffName?: string, channel?: string, toEmail?: string) =>
    request<any>(`/conversations/${id}/reply`, {
      method: 'POST',
      body: JSON.stringify({ body, staffName, channel, toEmail }),
    }),
  toggleTakeover: (id: string, aiStatus?: string) =>
    request(`/conversations/${id}/takeover`, {
      method: 'POST',
      body: JSON.stringify({ aiStatus }),
    }),
  escalateConversation: (id: string, reason?: string, urgency?: string, suggested?: string) =>
    request(`/conversations/${id}/escalate`, {
      method: 'POST',
      body: JSON.stringify({ reason, urgency, suggested }),
    }),
  resolveConversation: (id: string) =>
    request(`/conversations/${id}/resolve`, {
      method: 'POST',
    }),

  // Upsells
  getUpsells: () => request<any[]>('/upsells'),
  getUpsellReport: () => request<{ rows: import('./types').Upsell[]; summary: import('./types').UpsellSummary }>('/upsells/report'),
  updateUpsellStatus: (id: string, status: string) =>
    request(`/upsells/${id}/status`, {
      method: 'PATCH',
      body: JSON.stringify({ status }),
    }),

  // WhatsApp Simulator
  getWaThreads: () => request<any[]>('/whatsapp/threads'),
  replyToWhatsAppThread: (id: string, message: string, requestId: string) => request<{ saved: boolean; deliveryStatus: string; duplicate?: boolean }>(`/whatsapp/threads/${encodeURIComponent(id)}/reply`, { method: 'POST', body: JSON.stringify({ message, requestId }) }),
  sendWaAction: (data: any) =>
    request('/whatsapp/action', {
      method: 'POST',
      body: JSON.stringify(data),
    }),

  // Manager & Health
  getDailyReports: (date?: string) => request<any>(`/reports${date ? `?date=${encodeURIComponent(date)}` : ''}`),
  getOccupancySummary: () => request<OccupancySummary>('/reports/occupancy'),
  getRoomReadiness: () => request<{ rooms: ReadyRoom[] }>('/room-readiness'),
  updateRoomReadiness: (room: string, input: unknown) => request(`/room-readiness/${encodeURIComponent(room)}`, { method: 'PATCH', body: JSON.stringify(input) }),
  reportHousekeepingRepair: (id: string, input: unknown) => request<{ id: string }>(`/operations/tasks/${encodeURIComponent(id)}/maintenance`, { method: 'POST', body: JSON.stringify(input) }),
  getGuestHandoffs: () => request<GuestHandoff[]>('/guest-handoffs'),
  enableGuestHandoff: (data: unknown) => request<GuestHandoff>('/guest-handoffs', { method: 'POST', body: JSON.stringify(data) }),
  actGuestHandoff: (id: string, data: unknown) => request<GuestHandoff>('/guest-handoffs/' + encodeURIComponent(id) + '/actions', { method: 'POST', body: JSON.stringify(data) }),
  getOperationalBlockers: () => request<{ today: string; timezone: string; blockers: OperationalBlocker[] }>('/operational-blockers'),
  saveOperationalBlocker: (id: string | undefined, data: unknown) => request<OperationalBlocker>(`/operational-blockers${id ? '/' + encodeURIComponent(id) : ''}`, { method: id ? 'PATCH' : 'POST', body: JSON.stringify(data) }),
  resolveOperationalBlocker: (id: string, data: unknown) => request(`/operational-blockers/${encodeURIComponent(id)}/resolve`, { method: 'POST', body: JSON.stringify(data) }),
  reviewCarriedWork: (id: string, data: unknown) => request(`/operational-blockers/carry/${encodeURIComponent(id)}/review`, { method: 'POST', body: JSON.stringify(data) }),
  getOperations: () => request<any>('/operations'),
  changeHousekeepingPlan: (id: string | undefined, data: unknown) => request<{ deliveryStatus: string; lastError?: string }>(`/operations/housekeeping/changes${id ? '/' + encodeURIComponent(id) : ''}`, { method: id ? 'PATCH' : 'POST', body: JSON.stringify(data) }),
  updateOperation: (id: string, data: any) => request<any>(`/operations/tasks/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(data) }),
  assignOperations: (data: any) => request<any>('/operations/assignments', { method: 'POST', body: JSON.stringify(data) }),
  assignHousekeepingRequest: (id: string, data: { workerId: string; version: number; requestKey: string }) => request<{ task: Task; assignment: { deliveryStatus: string; lastError?: string } }>(`/operations/requests/${encodeURIComponent(id)}/assign`, { method: 'POST', body: JSON.stringify(data) }),
  getOperationalAssignments: () => request<any[]>('/operations/assignments'),
  saveHousekeepingWorker: (id: string | undefined, data: any) => request<any>(`/operations/workers${id ? '/' + encodeURIComponent(id) : ''}`, { method: id ? 'PATCH' : 'POST', body: JSON.stringify(data) }),
  getHousekeepingConfig: () => request<any>('/operations/config'),
  saveHousekeepingConfig: (data: any) => request<any>('/operations/config', { method: 'PUT', body: JSON.stringify(data) }),
  reviewDailyReport: (data: any) => request<any>('/reports/review', { method: 'PATCH', body: JSON.stringify(data) }),
  getReportSource: () => request<any>('/reports/source'),
  getReportingRules: () => request<any>('/reports/rules'),
  saveReportingRules: (version: number, rules: unknown) => request<any>('/reports/rules', { method: 'PUT', body: JSON.stringify({ version, rules }) }),
  importReportingRules: (version: number) => request<any>('/reports/rules/import', { method: 'POST', body: JSON.stringify({ version }) }),
  createReportSource: (engineHotelId: string) => request<any>('/reports/source', { method: 'POST', body: JSON.stringify({ engineHotelId }) }),
  getBriefing: () => request<any>('/manager/briefing'),
  getActivity: () => request<any[]>('/manager/activity'),
  getAiRules: () => request<any>('/manager/rules'),
  saveAiRules: (data: { aiMode?: string; rules?: Array<{ topic: string; mode: string; note?: string }> }) =>
    request<any>('/manager/rules', {
      method: 'PUT',
      body: JSON.stringify(data),
    }),
  getKnowledgeManagement: () => request<KnowledgeManagementData>('/knowledge/management'),
  saveKnowledgeEntry: (entry: KnowledgeEntry) => request<KnowledgeEntry>(entry.id ? `/knowledge/entries/${entry.id}` : '/knowledge/entries', { method: entry.id ? 'PUT' : 'POST', body: JSON.stringify(entry) }),
  deleteKnowledgeEntry: (id: string) => request(`/knowledge/entries/${id}`, { method: 'DELETE' }),
  approveKnowledgeGap: (id: string, answer: string, category: string) => request(`/knowledge/gaps/${id}/approve`, { method: 'POST', body: JSON.stringify({ answer, category }) }),
  dismissKnowledgeGap: (id: string) => request(`/knowledge/gaps/${id}/dismiss`, { method: 'POST' }),
  getKnowledge: () => request<any[]>('/knowledge'),
  getKnowledgeDocs: () => request<any[]>('/knowledge'),
  uploadKnowledgeDoc: (file: File, category?: string) => {
    const formData = new FormData();
    formData.append('file', file);
    if (category) {
      formData.append('category', category);
    }
    return request<any>('/knowledge', {
      method: 'POST',
      body: formData,
    });
  },
  deleteKnowledgeDoc: (id: string) =>
    request<any>(`/knowledge/${id}`, {
      method: 'DELETE',
    }),
  getHealth: () => request<any>('/health'),

  // Onboarding & Setup
  getOnboarding: () => request<any>('/onboarding/status'),
  getHotelProfile: () => request<any>('/onboarding/profile'),
  saveHotelProfile: (profileData: any) =>
    request('/onboarding/profile', {
      method: 'POST',
      body: JSON.stringify(profileData),
    }),
  saveTopology: (topology: string) =>
    request('/onboarding/topology', {
      method: 'POST',
      body: JSON.stringify({ topology }),
    }),
  saveOnboardingStep: (stepKey: string, data?: any) =>
    (stepKey === 'users' && data?.email ? invitationRequest('/onboarding/step', { stepKey, data }) : request('/onboarding/step', {
      method: 'POST',
      body: JSON.stringify({ stepKey, data }),
    })),
  completeOnboarding: () =>
    request('/onboarding/complete', {
      method: 'POST',
    }),
  // Users & Staff
  getUsers: () => request<any[]>('/users'),
  updateStaffContact: (id: string, data: { title: string; phone: string; whatsapp: boolean }) =>
    request<{ id: string; title: string; phone: string; whatsapp: boolean }>(`/users/${encodeURIComponent(id)}/contact`, { method: 'PUT', body: JSON.stringify(data) }),
  inviteUser: (data: { email: string; role: string; name?: string; title?: string; phone?: string; whatsapp?: boolean }) =>
    invitationRequest<any>('/users/invite', data),
  updateUserRole: (id: string, role: string) =>
    request<any>(`/users/${id}/role`, {
      method: 'PUT',
      body: JSON.stringify({ role }),
    }),
  deleteUser: (id: string) =>
    request<any>(`/users/${id}`, {
      method: 'DELETE',
    }),

  // Billing & Subscriptions
  getSubscription: () => request<any>('/billing/subscription'),
  getInvoices: () => request<any[]>('/billing/invoices'),
  updateSubscription: (data: { plan?: string; billingCycle?: string; rooms?: number }) =>
    request<any>('/billing/subscription', {
      method: 'PUT',
      body: JSON.stringify(data),
    }),
  // Email Integration
  getEmailStatus: () =>
    request<{ connected: boolean; provider: string | null; email: string | null; lastSyncAt?: string | null }>('/email/status'),
  disconnectEmail: () =>
    request<{ disconnected: boolean }>('/email/disconnect', { method: 'POST' }),
  getGoogleOAuthUrl: (redirectBack: string = '/onboarding', hotelId?: string) =>
    request<{ url: string; hotelId: string }>(
      `/email/oauth/google?redirectBack=${encodeURIComponent(redirectBack)}${hotelId ? `&hotelId=${encodeURIComponent(hotelId)}` : ''}`
    ),
  getMicrosoftOAuthUrl: (redirectBack: string = '/onboarding') =>
    request<{ url: string; hotelId: string }>(`/email/oauth/microsoft?redirectBack=${encodeURIComponent(redirectBack)}`),
  syncGmail: () =>
    request<any>('/email/sync', { method: 'POST' }),
  getOnboardingStatus: () =>
    request<any>('/onboarding/status'),
  testEmailConnection: (data: { email: string; password?: string; host?: string; port?: number; method?: string; settings?: import('./types').EmailServerSettings | null; smtpPassword?: string }) =>

    request<any>('/email/test-connection', {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  sendGuestEmail: (data: { conversationId?: string; toEmail: string; subject?: string; text: string; author?: string; threadId?: string }) =>
    request<any>('/email/send', {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  getDashboardTrends: () =>
    request<{
      weekdays: string[];
      conversationTrend: number[];
      aiTrend: number[];
      upsellTrend: number[];
      hasData: boolean;
    }>('/manager/trends'),
  // WhatsApp Embedded Signup
  exchangeMetaEmbeddedSignup: (data: {
    code?: string;
    onboardingMode?: 'standard' | 'coexistence';
    wabaId?: string;
    phoneNumberId?: string;
    displayPhoneNumber?: string;
    targetType?: string;
    pin?: string;
    hotelId?: string;
  }) =>
    request<any>('/whatsapp/embedded-signup', {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  // WhatsApp Direct API Credentials Connection
  connectManualWhatsApp: (data: {
    phoneNumberId: string;
    accessToken: string;
    displayPhoneNumber?: string;
    wabaId?: string;
    targetType?: string;
    pin?: string;
    hotelId?: string;
  }) =>
    request<any>('/whatsapp/connect-manual', {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  getWhatsAppStatus: () => request<any>('/whatsapp/status'),
  disconnectWhatsApp: () =>
    request<any>('/whatsapp/disconnect', {
      method: 'POST',
    }),
  sendWhatsAppTestMessage: (to: string, message?: string, targetType = 'guest') =>
    request<any>('/whatsapp/send', {
      method: 'POST',
      body: JSON.stringify({ to, targetType, message: message || 'Hello! This is a test message from Hotelogx One.' }),
    }),
};



