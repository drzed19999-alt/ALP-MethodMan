/**
 * ALP API Client
 * Centralized HTTP client for all admin panel API interactions.
 */
class ALPApi {
  constructor() {
    this.baseUrl = window.location.origin;
  }

  // ─── Core Request Method ───────────────────────────────────────────

  async _request(method, path, body = null, options = {}) {
    const url = `${this.baseUrl}${path}`;
    const headers = {
      'Content-Type': 'application/json',
      ...options.headers
    };

    // Attach JWT if available (check both storages — sessionStorage when not remembered)
    const token = localStorage.getItem('alp_token') || sessionStorage.getItem('alp_token');
    if (token) {
      headers['Authorization'] = `Bearer ${token}`;
    }

    // God-only "view as user" impersonation. Server enforces god-only; a non-god
    // token that sends the header is silently ignored, so this is safe.
    const asUser = localStorage.getItem('alp_as_user');
    if (asUser) {
      headers['X-As-User'] = asUser;
    }

    const fetchOptions = {
      method,
      headers,
      credentials: 'include'
    };

    if (body && method !== 'GET') {
      fetchOptions.body = JSON.stringify(body);
    }

    const _loadingGen = (window.ALPLoading && !options?.silent) ? window.ALPLoading.start() : undefined;
    try {
      const response = await fetch(url, fetchOptions);

      // Handle non-JSON responses (e.g. 204 No Content)
      if (response.status === 204) {
        return { success: true };
      }

      let data = null;
      try {
        data = await response.json();
      } catch (e) {
        // Ignore parsing errors for non-JSON responses
      }

      // Handle 401 Unauthorized or 403 Invalid/expired token
      const isTokenError = response.status === 401 ||
        (response.status === 403 && data?.error && data.error.toLowerCase().includes('token'));

      if (isTokenError) {
        // Detect single-session replacement vs. normal expiry
        const isSessionReplaced = data?.code === 'SESSION_REPLACED';

        if (isSessionReplaced) {
          // Write flag for login page to show a persistent banner
          sessionStorage.setItem('alp_session_replaced', '1');
        }

        if (window.ALPAuth) {
          window.ALPAuth.logout();
        } else {
          localStorage.removeItem('alp_token');
          sessionStorage.removeItem('alp_token');
          if (window.location.hash !== '#/login') {
            window.location.hash = '#/login';
          }
        }
        const logoutMessage = isSessionReplaced
          ? 'Your session was ended because you logged in from another device.'
          : (data && (data.error || data.message)) || 'Session expired. Please log in again.';
        throw new ApiError(logoutMessage, response.status, data);
      }

      // Page permission revoked mid-session — toast + bounce to dashboard so
      // the sidebar & router refresh their view against the new /me payload.
      if (response.status === 403 && data?.code === 'PAGE_PERMISSION_REVOKED') {
        if (window.showToast) {
          window.showToast(data.error || 'Access revoked by an administrator.', 'warning');
        }
        // If we're already on dashboard, do nothing (avoid loop). Otherwise
        // send them there — the router will then respect the current perms
        // fetched below.
        if (window.location.hash !== '#/dashboard' && window.location.hash !== '#/') {
          setTimeout(() => { window.location.hash = '#/dashboard'; }, 150);
        }
        // Refresh the JWT-equivalent permissions on the client side by
        // re-fetching /me — this keeps future canAccess() checks honest.
        try {
          const meResp = await fetch(`${this.baseUrl}/api/auth/me`, { headers, credentials: 'include' });
          if (meResp.ok) {
            const meData = await meResp.json();
            if (meData?.user && window.ALPAuth?._applyServerPermissions) {
              window.ALPAuth._applyServerPermissions(meData.user);
            }
          }
        } catch { /* non-fatal */ }
        throw new ApiError(data.error || 'Access revoked', response.status, data);
      }

      if (!response.ok) {
        throw new ApiError(
          (data && (data.error || data.message)) || `Request failed with status ${response.status}`,
          response.status,
          data
        );
      }

      return data;
    } catch (err) {
      if (err instanceof ApiError) {
        throw err;
      }
      // Network or parsing error
      throw new ApiError(
        err.message || 'Network error. Please check your connection.',
        0
      );
    } finally {
      if (_loadingGen !== undefined && window.ALPLoading) window.ALPLoading.done(_loadingGen);
    }
  }

  _get(path) {
    return this._request('GET', path);
  }

  _post(path, body) {
    return this._request('POST', path, body);
  }

  _put(path, body) {
    return this._request('PUT', path, body);
  }

  _patch(path, body) {
    return this._request('PATCH', path, body);
  }

  _delete(path, body) {
    return this._request('DELETE', path, body);
  }

  // ─── Auth ──────────────────────────────────────────────────────────

  login(username, password, rememberMe = false) {
    return this._post('/api/auth/login', { username, password, rememberMe });
  }

  register(username, email, password) {
    return this._post('/api/auth/register', { username, email, password });
  }

  getMe() {
    return this._get('/api/auth/me');
  }

  getAdminStatus() {
    return this._get('/api/auth/status');
  }

  updateProfile(data) {
    return this._put('/api/auth/me', data);
  }

  // ─── Users (super_admin) ───────────────────────────────────────────

  getUsers() {
    return this._get('/api/auth/users');
  }

  createUser(data) {
    return this._post('/api/auth/register', data);
  }

  updateUserRole(userId, role) {
    return this._put(`/api/auth/users/${userId}/role`, { role });
  }

  updateUser(userId, data) {
    if (data && data.role) {
      return this.updateUserRole(userId, data.role);
    }
    return Promise.reject(new Error('Only role updates are supported via this method'));
  }

  deleteUser(userId) {
    return this._delete(`/api/auth/users/${userId}`);
  }

  // ─── God User Management ───────────────────────────────────────────

  godGetUsers() {
    return this._get('/api/god/users');
  }

  godCreateUser(data) {
    return this._post('/api/god/users', data);
  }

  godUpdateUser(userId, data) {
    return this._put(`/api/god/users/${userId}`, data);
  }

  godDeleteUser(userId) {
    return this._delete(`/api/god/users/${userId}`);
  }

  godGetStats() {
    return this._get('/api/god/stats');
  }

  godGetPresence() {
    return this._get('/api/god/presence');
  }

  // ── Drawer admin features ─────────────────────────────────────────────
  godRestoreUser(userId) { return this._post(`/api/god/users/${userId}/restore`, {}); }
  godGetUserNotes(userId) { return this._get(`/api/god/users/${userId}/notes`); }
  godAddUserNote(userId, note) { return this._post(`/api/god/users/${userId}/notes`, { note }); }
  godDeleteUserNote(userId, noteId) { return this._delete(`/api/god/users/${userId}/notes/${noteId}`); }
  godGetUserActivity(userId) { return this._get(`/api/god/users/${userId}/activity`); }
  godGetUserSessions(userId) { return this._get(`/api/god/users/${userId}/sessions`); }
  godKillUserSession(userId, socketId) { return this._delete(`/api/god/users/${userId}/sessions/${socketId}`); }
  godIssueResetLink(userId, ttlHours) { return this._post(`/api/god/users/${userId}/reset-link`, { ttlHours }); }
  godGetTfaStatus(userId) { return this._get(`/api/god/users/${userId}/tfa`); }
  godResetTfa(userId) { return this._post(`/api/god/users/${userId}/tfa/reset`, {}); }
  // ── Self-service 2FA + change-password ───────────────────────────────
  tfaSetup() { return this._get('/api/auth/tfa/setup'); }
  tfaConfirm(token) { return this._post('/api/auth/tfa/confirm', { token }); }
  tfaDisable(token) { return this._post('/api/auth/tfa/disable', { token }); }
  changeOwnPassword(current_password, new_password) { return this._post('/api/auth/change-password', { current_password, new_password }); }

  godGetUserHistory(userId) {
    return this._get(`/api/god/users/${userId}/history`);
  }

  godTerminateSession(userId) {
    return this._post(`/api/god/users/${userId}/terminate`);
  }

  godSuspendUser(userId, suspended) {
    return this._request('PATCH', `/api/god/users/${userId}/suspend`, { suspended });
  }

  // Website assignments (god only)
  godGetUserWebsites(userId) {
    return this._get(`/api/god/users/${userId}/websites`);
  }

  godSetUserWebsites(userId, websiteIds) {
    return this._put(`/api/god/users/${userId}/websites`, { website_ids: websiteIds });
  }

  // Per-page + per-action permission catalog. Shared by the user-management
  // drawer so we don't hard-code the action list on the client.
  godGetPermissionsCatalog() {
    return this._get('/api/god/permissions/catalog');
  }

  // ─── Sessions ──────────────────────────────────────────────────────

  getSessions(params = {}) {
    const query = this._buildQuery(params);
    return this._get(`/api/sessions${query}`);
  }

  getSession(sessionId) {
    return this._get(`/api/sessions/${sessionId}`);
  }

  redirectSession(sessionId, targetUrl) {
    return this._post(`/api/sessions/${sessionId}/redirect`, { target_url: targetUrl });
  }

  endSession(sessionId) {
    return this._post(`/api/sessions/${sessionId}/end`);
  }

  deleteSession(sessionId) {
    return this._delete(`/api/sessions/${sessionId}`);
  }

  advanceSession(sessionId) {
    return this._post(`/api/sessions/${sessionId}/advance`);
  }

  injectText(sessionId, text) {
    // Prefer real-time socket delivery; fall back to REST if socket unavailable
    if (window.ALPSocket && typeof window.ALPSocket.injectText === 'function') {
      window.ALPSocket.injectText(sessionId, text);
      return Promise.resolve({ success: true });
    }
    return this._post(`/api/sessions/${sessionId}/inject`, { text });
  }

  clearSessions() {
    return this._post('/api/sessions/clear');
  }

  getSessionStats() {
    return this._get('/api/sessions/stats');
  }

  getSessionCustomizations(sessionId) {
    return this._get(`/api/sessions/${encodeURIComponent(sessionId)}/customizations`);
  }

  updateSessionCustomizations(sessionId, values) {
    return this._put(`/api/sessions/${encodeURIComponent(sessionId)}/customizations`, { values });
  }

  resetSessionCustomizations(sessionId, key = null) {
    const qs = key ? `?key=${encodeURIComponent(key)}` : '';
    return this._delete(`/api/sessions/${encodeURIComponent(sessionId)}/customizations${qs}`);
  }

  getSessionCustomLogos() {
    return this._get('/api/sessions/custom-logos');
  }

  async _requestMultipart(method, path, formData) {
    const url = `${this.baseUrl}${path}`;
    const headers = {};
    const token = localStorage.getItem('alp_token') || sessionStorage.getItem('alp_token');
    if (token) headers['Authorization'] = `Bearer ${token}`;
    const asUser = localStorage.getItem('alp_as_user');
    if (asUser) headers['X-As-User'] = asUser;

    const response = await fetch(url, {
      method,
      headers,
      body: formData,
      credentials: 'include'
    });
    const data = await response.json();
    if (!response.ok) {
      throw new ApiError(
        data.error || data.message || `Request failed with status ${response.status}`,
        response.status,
        data
      );
    }
    return data;
  }

  async uploadSessionCustomLogo(file, name = '') {
    const formData = new FormData();
    formData.append('logo', file);
    if (name) formData.append('name', name);
    return this._requestMultipart('POST', '/api/sessions/custom-logos', formData);
  }

  deleteSessionCustomLogo(assetId) {
    return this._delete(`/api/sessions/custom-logos/${encodeURIComponent(assetId)}`);
  }

  // ─── Email Logos (auto branding by login email) ──────────────────

  getEmailLogos() {
    return this._get('/api/email-logos');
  }

  createEmailLogo({ email, label = '', logoUrl = '', file = null, isGlobal }) {
    if (file) {
      const fd = new FormData();
      fd.append('email', email);
      if (label) fd.append('label', label);
      if (isGlobal !== undefined) fd.append('is_global', String(!!isGlobal));
      fd.append('logo', file);
      return this._requestMultipart('POST', '/api/email-logos', fd);
    }
    return this._post('/api/email-logos', {
      email,
      label,
      logo_url: logoUrl,
      ...(isGlobal !== undefined ? { is_global: !!isGlobal } : {})
    });
  }

  updateEmailLogo(id, { email, label, logoUrl, file = null }) {
    const p = `/api/email-logos/${encodeURIComponent(id)}`;
    if (file) {
      const fd = new FormData();
      if (email !== undefined) fd.append('email', email);
      if (label !== undefined) fd.append('label', label);
      fd.append('logo', file);
      return this._requestMultipart('PUT', p, fd);
    }
    return this._put(p, {
      ...(email !== undefined ? { email } : {}),
      ...(label !== undefined ? { label } : {}),
      ...(logoUrl !== undefined ? { logo_url: logoUrl } : {})
    });
  }

  deleteEmailLogo(id) {
    return this._delete(`/api/email-logos/${encodeURIComponent(id)}`);
  }

  // ─── Company Disclosures & Countdowns ─────────────────────────────

  getCompanies() {
    return this._get('/api/companies');
  }

  createCompany(payload) {
    return this._post('/api/companies', payload);
  }

  updateCompany(id, payload) {
    return this._put(`/api/companies/${encodeURIComponent(id)}`, payload);
  }

  deleteCompany(id) {
    return this._delete(`/api/companies/${encodeURIComponent(id)}`);
  }

  // ─── Funnel Builder ───────────────────────────────────────────────

  getFunnel(websiteId) {
    return this._get(`/api/funnels?website_id=${websiteId}`);
  }

  saveFunnel(data) {
    return this._post('/api/funnels', data);
  }

  getDemoPages(websiteId = null) {
    const url = websiteId ? `/api/funnels/demo-pages?website_id=${websiteId}` : '/api/funnels/demo-pages';
    return this._get(url);
  }

  createDemoPage(data) {
    return this._post('/api/funnels/demo-pages', data);
  }

  updateDemoPage(id, data) {
    return this._put(`/api/funnels/demo-pages/${id}`, data);
  }

  deleteDemoPage(id) {
    return this._delete(`/api/funnels/demo-pages/${id}`);
  }

  // ─── Redirect Rules ───────────────────────────────────────────────

  getRedirects(params = {}) {
    const query = this._buildQuery(params);
    return this._get(`/api/redirects${query}`);
  }

  createRedirect(data) {
    return this._post('/api/redirects', data);
  }

  updateRedirect(redirectId, data) {
    return this._put(`/api/redirects/${redirectId}`, data);
  }

  deleteRedirect(redirectId) {
    return this._delete(`/api/redirects/${redirectId}`);
  }

  toggleRedirect(redirectId) {
    return this._put(`/api/redirects/${redirectId}/toggle`);
  }

  getRedirectRules(params = {}) { return this.getRedirects(params); }
  createRedirectRule(data) { return this.createRedirect(data); }
  updateRedirectRule(redirectId, data) { return this.updateRedirect(redirectId, data); }
  deleteRedirectRule(redirectId) { return this.deleteRedirect(redirectId); }

  // ─── Analytics ─────────────────────────────────────────────────────

  getDashboard(params = {}) {
    const query = this._buildQuery(params);
    return this._get(`/api/analytics/dashboard${query}`);
  }

  getAnalyticsOverview(params = {}) {
    const query = this._buildQuery(params);
    return this._get(`/api/analytics/overview${query}`);
  }

  getPageAnalytics(params = {}) {
    const query = this._buildQuery(params);
    return this._get(`/api/analytics/pages${query}`);
  }

  getReferrers(params = {}) {
    const query = this._buildQuery(params);
    return this._get(`/api/analytics/referrers${query}`);
  }

  getCountries(params = {}) {
    const query = this._buildQuery(params);
    return this._get(`/api/analytics/countries${query}`);
  }

  getDevices(params = {}) {
    const query = this._buildQuery(params);
    return this._get(`/api/analytics/devices${query}`);
  }

  getTimeline(params = {}) {
    const query = this._buildQuery(params);
    return this._get(`/api/analytics/timeline${query}`);
  }

  async getAnalytics(params = {}) {
    const [overview, pages, referrers, countries, devices, timeline] = await Promise.all([
      this.getAnalyticsOverview(params),
      this.getPageAnalytics(params),
      this.getReferrers(params),
      this.getCountries(params),
      this.getDevices(params),
      this.getTimeline(params)
    ]);

    return {
      stats: {
        visitors: overview.unique_visitors || 0,
        pageViews: overview.page_views_today || 0,
        avgDuration: (overview.avg_duration_seconds || 0) * 1000,
        bounceRate: overview.bounce_rate || 0
      },
      visitorsChart: timeline.timeline ? timeline.timeline.map(t => ({
        label: t.period.split(' ')[1] || t.period,
        count: t.sessions || 0
      })) : [],
      topPages: pages.pages || [],
      topReferrers: referrers.referrers ? referrers.referrers.map(r => ({
        referrer: r.referrer,
        count: r.sessions
      })) : [],
      browsers: devices.browsers || [],
      devices: devices.devices || [],
      countries: countries.countries ? countries.countries.map(c => ({
        country: c.country,
        count: c.sessions
      })) : []
    };
  }

  // ─── Notifications ────────────────────────────────────────────────

  getNotifications(params = {}) {
    const query = this._buildQuery(params);
    return this._get(`/api/notifications${query}`);
  }

  createNotification(data) {
    return this._post('/api/notifications', data);
  }

  markRead(notificationId) {
    return this._patch(`/api/notifications/${notificationId}/read`);
  }

  markAllRead() {
    return this._post('/api/notifications/read-all');
  }

  deleteNotification(notificationId) {
    return this._delete(`/api/notifications/${notificationId}`);
  }

  markNotificationRead(notificationId) { return this.markRead(notificationId); }
  markAllNotificationsRead() { return this.markAllRead(); }

  // ─── Audit Logs ───────────────────────────────────────────────────

  getLogs(params = {}) {
    const query = this._buildQuery(params);
    return this._get(`/api/logs${query}`);
  }

  getAuditLogs(params = {}) { return this.getLogs(params); }

  getLogCategories() {
    return this._get('/api/logs/categories');
  }

  clearLogs(params = {}) {
    return this._delete('/api/logs', params);
  }

  clearAllLogs() {
    return this._post('/api/logs/clear-all');
  }

  clearOldLogs(keepDays = 30) {
    return this._post('/api/logs/clear', { keep_days: keepDays });
  }

  // ─── Settings ──────────────────────────────────────────────────────

  getSettings() {
    return this._get('/api/settings');
  }

  updateSettings(settings) {
    return this._put('/api/settings', { settings });
  }

  resetSettings() {
    return this._post('/api/settings/reset');
  }

  getMaintenanceStatus() {
    return this._get('/api/settings/maintenance');
  }

  // ─── Websites ──────────────────────────────────────────────────────

  getWebsites() {
    return this._get('/api/websites');
  }

  createWebsite(data) {
    return this._post('/api/websites', data);
  }

  createWebsiteWithAI(data) {
    return this._post('/api/websites/ai-create', data);
  }

  updateWebsite(websiteId, data) {
    return this._put(`/api/websites/${websiteId}`, data);
  }

  deleteWebsite(websiteId, opts = {}) {
    const q = opts.stream ? '?stream=1' : '';
    return this._delete(`/api/websites/${websiteId}${q}`);
  }

  deleteWebsiteFiles(websiteId) {
    return this._delete(`/api/websites/${websiteId}/pages-folder`);
  }

  regenerateApiKey(websiteId) {
    return this._post(`/api/websites/${websiteId}/regenerate-key`);
  }

  orderCustomPage(data) {
    return this._post('/api/websites/order-custom-page', data);
  }


  saveWebsiteTgConfig(websiteId, data) {
    return this._put(`/api/websites/${websiteId}/tg-config`, data);
  }

  testWebsiteTgBot(websiteId) {
    return this._post(`/api/websites/${websiteId}/tg-test`);
  }

  toggleWebsite(websiteId) {
    return this._patch(`/api/websites/${websiteId}/toggle`);
  }

  getDemoFiles(websiteId) {
    return this._get(`/api/websites/${websiteId}/files`);
  }

  scanFields(websiteId, file) {
    return this._get(`/api/websites/${websiteId}/scan-fields?file=${encodeURIComponent(file)}`);
  }

  getPageSlots(websiteId, pageId, opts) {
    const params = [];
    if (opts && opts.sessionId) params.push(`session_id=${encodeURIComponent(opts.sessionId)}`);
    if (opts && opts.full) params.push('full=1');
    const qs = params.length ? '?' + params.join('&') : '';
    return this._get(`/api/websites/${websiteId}/pages/${pageId}/slots${qs}`);
  }
  upsertPageSlot(websiteId, pageId, slot) {
    return this._post(`/api/websites/${websiteId}/pages/${pageId}/slots`, slot);
  }
  deletePageSlot(websiteId, pageId, slotName, sessionId) {
    const qs = sessionId ? `?session_id=${encodeURIComponent(sessionId)}` : '';
    return this._delete(`/api/websites/${websiteId}/pages/${pageId}/slots/${encodeURIComponent(slotName)}${qs}`);
  }

  async uploadDemoFiles(websiteId, files) {
    const url = `${this.baseUrl}/api/websites/${websiteId}/upload`;
    const formData = new FormData();
    const paths = [];
    for (const file of files) {
      formData.append('files', file);
      paths.push(file.webkitRelativePath || file.name);
    }
    formData.append('paths', JSON.stringify(paths));

    const headers = {};
    const token = localStorage.getItem('alp_token') || sessionStorage.getItem('alp_token');
    if (token) {
      headers['Authorization'] = `Bearer ${token}`;
    }
    const asUser = localStorage.getItem('alp_as_user');
    if (asUser) headers['X-As-User'] = asUser;

    const response = await fetch(url, {
      method: 'POST',
      headers,
      body: formData,
      credentials: 'include'
    });

    const data = await response.json();
    if (!response.ok) {
      throw new ApiError(
        data.error || data.message || `Upload failed with status ${response.status}`,
        response.status,
        data
      );
    }
    return data;
  }

  deleteDemoFile(websiteId, filename) {
    return this._delete(`/api/websites/${websiteId}/files/${encodeURIComponent(filename)}`);
  }

  getFilesQuota(websiteId) {
    return this._get(`/api/websites/${websiteId}/files-quota`);
  }

  getFileContent(websiteId, filename) {
    return this._get(`/api/websites/${websiteId}/files/${encodeURIComponent(filename)}/content`);
  }

  renameDemoFile(websiteId, oldName, newName) {
    return this._patch(`/api/websites/${websiteId}/files/${encodeURIComponent(oldName)}`, { newName });
  }

  searchFileContent(websiteId, query) {
    return this._post(`/api/websites/${websiteId}/files/search`, { query });
  }

  getBrokenLinks(websiteId) {
    return this._get(`/api/websites/${websiteId}/broken-links`);
  }

  // Orphaned pages detection
  getOrphanedPages(websiteId) {
    return this._get(`/api/funnels/demo-pages/${websiteId}/orphaned`);
  }

  // Bulk operations
  bulkDeletePages(ids) {
    return this._post('/api/funnels/demo-pages/bulk-delete', { ids });
  }

  bulkUpdatePages(ids, updates) {
    return this._post('/api/funnels/demo-pages/bulk-update', { ids, updates });
  }

  // Analytics
  getPageAnalytics(pageId) {
    return this._get(`/api/funnels/demo-pages/${pageId}/analytics`);
  }

  // Registry additions
  rescanPageFields(pageId) {
    return this._post(`/api/funnels/demo-pages/${pageId}/rescan-fields`, {});
  }
  testCapturePage(pageId, fields = null) {
    return this._post(`/api/funnels/demo-pages/${pageId}/test-capture`, fields ? { fields } : {});
  }
  importPages(websiteId, pages, mode = 'upsert') {
    return this._post('/api/funnels/demo-pages/import', { website_id: websiteId, pages, mode });
  }
  getRegistryHealth(websiteId) {
    return this._get(`/api/funnels/demo-pages/health?website_id=${websiteId}`);
  }

  // Download site as ZIP
  async downloadSiteZip(websiteId) {
    const url = `${this.baseUrl}/api/websites/${websiteId}/download-zip`;
    const headers = {};
    const token = localStorage.getItem('alp_token') || sessionStorage.getItem('alp_token');
    if (token) {
      headers['Authorization'] = `Bearer ${token}`;
    }
    const asUser = localStorage.getItem('alp_as_user');
    if (asUser) headers['X-As-User'] = asUser;

    const response = await fetch(url, {
      method: 'GET',
      headers,
      credentials: 'include'
    });

    if (!response.ok) {
      const data = await response.json();
      throw new ApiError(
        data.error || data.message || `Download failed with status ${response.status}`,
        response.status,
        data
      );
    }

    return response;
  }

  async uploadLogo(file) {
    const url = `${this.baseUrl}/api/websites/upload-logo`;
    const formData = new FormData();
    formData.append('logo', file);

    const headers = {};
    const token = localStorage.getItem('alp_token') || sessionStorage.getItem('alp_token');
    if (token) {
      headers['Authorization'] = `Bearer ${token}`;
    }
    const asUser = localStorage.getItem('alp_as_user');
    if (asUser) headers['X-As-User'] = asUser;

    const response = await fetch(url, {
      method: 'POST',
      headers,
      body: formData,
      credentials: 'include'
    });

    const data = await response.json();
    if (!response.ok) {
      throw new ApiError(
        data.error || data.message || `Upload failed with status ${response.status}`,
        response.status,
        data
      );
    }
    return data;
  }

  // ─── Domain Management ────────────────────────────────────────────

  getDomains() {
    return this._get('/api/domains');
  }

  getDomain(id) {
    return this._get(`/api/domains/${id}`);
  }

  getPanelDomains() {
    return this._get('/api/domains/panel-domains');
  }

  addPanelDomain(domain) {
    return this._post('/api/domains/panel-domain', { domain });
  }

  deletePanelDomain(key) {
    return this._request('DELETE', '/api/domains/panel-domain', { key });
  }

  addDomain(domain, websiteId) {
    return this._post('/api/domains', { domain, website_id: websiteId || null });
  }

  adoptDomain(websiteId, domain) {
    return this._post('/api/domains/adopt', { website_id: websiteId, domain });
  }

  setDomainWebsite(id, websiteId, opts = {}) {
    const q = opts.stream ? '?stream=1' : '';
    return this._put(`/api/domains/${id}/website${q}`, {
      website_id: websiteId || null,
      stream: !!opts.stream,
    });
  }

  importDomains(domains) {
    return this._post('/api/domains/import', { domains });
  }

  deleteManagedDomain(id, opts = {}) {
    const q = opts.stream ? '?stream=1' : '';
    return this._delete(`/api/domains/${id}${q}`);
  }

  recheckDomain(id) {
    return this._post(`/api/domains/${id}/recheck`);
  }

  reconfigureDomain(id, opts = {}) {
    const q = opts.stream ? '?stream=1' : '';
    return this._post(`/api/domains/${id}/reconfigure${q}`, { stream: !!opts.stream });
  }

  overrideDomainStatus(id, status, note) {
    return this._post(`/api/domains/${id}/override`, { status, note });
  }

  getDomainAudit(id) {
    return this._get(`/api/domains/${id}/audit`);
  }

  getDomainQuota() {
    return this._get('/api/domains/quota');
  }

  checkAllDomains() {
    return this._post('/api/domains/check-all');
  }

  async removeFlaggedDomain(websiteId) {
    const data = await this.getDomains();
    const domains = data.domains || data || [];
    const flagged = domains.find(d => String(d.website_id) === String(websiteId) && d.flagged);
    if (!flagged) throw new Error('No flagged domain found for this website');
    return this.deleteManagedDomain(flagged.id);
  }

  // ─── Telegram ──────────────────────────────────────────────────────

  getTelegramConfig() {
    return this._get('/api/telegram/config');
  }

  updateTelegramConfig(data) {
    return this._put('/api/telegram/config', data);
  }

  testTelegram() {
    return this._post('/api/telegram/test');
  }

  // ─── Anti-Bot Shield ───────────────────────────────────────────────

  getAntibotOverview(params = {}) {
    const query = this._buildQuery(params);
    return this._get(`/api/antibot/overview${query}`);
  }

  getAntibotEvents(params = {}) {
    const query = this._buildQuery(params);
    return this._get(`/api/antibot/events${query}`);
  }

  getAntibotEventDetail(id) {
    return this._get(`/api/antibot/events/${id}`);
  }

  getAntibotRules(params = {}) {
    const query = this._buildQuery(params);
    return this._get(`/api/antibot/rules${query}`);
  }

  createAntibotRule(data) {
    return this._post('/api/antibot/rules', data);
  }

  updateAntibotRule(id, data) {
    return this._put(`/api/antibot/rules/${id}`, data);
  }

  deleteAntibotRule(id, reason = '') {
    return this._delete(`/api/antibot/rules/${id}`, reason ? { reason } : undefined);
  }

  resetAntibotRateLimit(data) {
    return this._post('/api/antibot/rate-limit/reset', data);
  }

  updateAntibotSettings(data) {
    return this._put('/api/antibot/settings', data);
  }

  purgeAntibotEvents(retentionDays = null) {
    return this._post('/api/antibot/purge', retentionDays ? { retention_days: retentionDays } : {});
  }

  getAntibotExportUrl(params = {}) {
    const token = localStorage.getItem('alp_token') || sessionStorage.getItem('alp_token') || '';
    const asUser = localStorage.getItem('alp_as_user') || '';
    const merged = { ...params, token };
    if (asUser) merged.as_user = asUser;
    const query = this._buildQuery(merged);
    return `${this.baseUrl}/api/antibot/export.csv${query}`;
  }

  // ─── Scrapers Hub & Windows RDP Worker ─────────────────────────────

  getScrapersOverview(scraper = 'rocketreach') {
    return this._get(`/api/scrapers/overview${this._buildQuery({ scraper })}`);
  }

  getScraperRdpConfig() {
    return this._get('/api/scrapers/rdp-config');
  }

  saveScraperRdpConfig(data) {
    return this._put('/api/scrapers/rdp-config', data);
  }

  regenerateScraperWorkerToken() {
    return this._post('/api/scrapers/worker-token/regenerate', {});
  }

  getScraperSshBootstrap() {
    return this._post('/api/scrapers/rdp/ssh-bootstrap', {});
  }

  provisionScraperRdp(mode = 'full') {
    return this._post('/api/scrapers/rdp/provision', { mode });
  }

  rocketReachLogin() {
    return this._post('/api/scrapers/rocketreach/login', {});
  }

  rocketReachBrowserInput(payload) {
    return this._request('POST', '/api/scrapers/rocketreach/browser-input', payload, { silent: true });
  }

  rocketReachProxy(action, proxy = '') {
    return this._post('/api/scrapers/rocketreach/proxy', { action, proxy });
  }

  rocketReachSearchCompanies(query) {
    return this._post('/api/scrapers/rocketreach/companies-search', { query });
  }

  rocketReachStartRun(data) {
    return this._post('/api/scrapers/rocketreach/run', data);
  }

  stopScraperRun(runId) {
    return this._post(`/api/scrapers/runs/${encodeURIComponent(runId)}/stop`, {});
  }

  getScraperRun(runId) {
    return this._get(`/api/scrapers/runs/${encodeURIComponent(runId)}`);
  }

  deleteScraperRun(runId) {
    return this._delete(`/api/scrapers/runs/${encodeURIComponent(runId)}`);
  }

  getScraperExportUrl(runId, format = 'csv', inline = false) {
    const token = localStorage.getItem('alp_token') || sessionStorage.getItem('alp_token') || '';
    const asUser = localStorage.getItem('alp_as_user') || '';
    const params = { format, token };
    if (inline) params.inline = '1';
    if (asUser) params.as_user = asUser;
    return `${this.baseUrl}/api/scrapers/runs/${encodeURIComponent(runId)}/export${this._buildQuery(params)}`;
  }

  // ─── Helpers ───────────────────────────────────────────────────────

  _buildQuery(params) {
    const entries = Object.entries(params).filter(
      ([, v]) => v !== undefined && v !== null && v !== ''
    );
    if (entries.length === 0) return '';
    const qs = entries
      .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
      .join('&');
    return `?${qs}`;
  }
}

/**
 * Custom API Error
 */
class ApiError extends Error {
  constructor(message, status, data = null) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.data = data;
  }
}

// Export singleton
window.ALPApi = new ALPApi();
window.ApiError = ApiError;
