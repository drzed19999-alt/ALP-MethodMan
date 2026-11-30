/**
 * Centralized In-Memory Deploy / VPS / Domain Stream Session Store
 *
 * Shared across `routes/deploy.js`, `routes/vps-dashboard.js`,
 * `routes/website-deploy.js`, `routes/domains.js`, and `routes/websites.js`
 * so every session ID is guaranteed to live in one Map regardless of route
 * require order, with monotonic `seq` indices for seamless SSE + HTTP polling.
 */

const { EventEmitter } = require('events');

const sessions = new Map();
const cleanupTimers = new Map();

const DEFAULT_TTL_MS = 15 * 60 * 1000;

function scheduleCleanup(id, delayMs = DEFAULT_TTL_MS) {
  const prev = cleanupTimers.get(id);
  if (prev) clearTimeout(prev);
  const timer = setTimeout(() => {
    cleanupTimers.delete(id);
    sessions.delete(id);
  }, delayMs);
  if (typeof timer.unref === 'function') timer.unref();
  cleanupTimers.set(id, timer);
}

function createSession(type, ownerId = null, ttlMs = DEFAULT_TTL_MS) {
  const id = `${type}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const emitter = new EventEmitter();
  emitter.setMaxListeners(25);
  const session = {
    id,
    type,
    ownerId: ownerId != null ? Number(ownerId) : null,
    status: 'running',
    startedAt: Date.now(),
    emitter,
    logs: [],
  };
  sessions.set(id, session);
  scheduleCleanup(id, ttlMs);
  return session;
}

function sessionEmit(session, event) {
  if (!session || !event) return;
  const seq = session.logs.length;
  const enriched = (typeof event === 'object' && event.seq == null)
    ? { ...event, seq }
    : event;

  if (enriched.type === 'done' && session.status === 'running') {
    session.status = (enriched.ok === false || enriched.success === false) ? 'failed' : 'done';
  } else if (enriched.type === 'error' && session.status === 'running') {
    session.status = 'error';
  }

  session.logs.push(enriched);
  session.emitter.emit('e', enriched);
}

function getSession(id) {
  if (!id) return null;
  return sessions.get(String(id)) || null;
}

function canAccessSession(session, userOrDecoded) {
  if (!userOrDecoded) return false;
  const uid = userOrDecoded.userId ?? userOrDecoded.id;
  const role = userOrDecoded.role;
  const isGodOrSuper = role === 'god' || role === 'super_admin';
  if (!session) return true;

  const isPanelSession = session.ownerId == null && (
    String(session.type || '').startsWith('panel') ||
    String(session.type || '').startsWith('deploy') ||
    String(session.type || '').startsWith('setup')
  );

  if (isPanelSession) return isGodOrSuper;
  if (session.ownerId != null) return isGodOrSuper || Number(uid) === Number(session.ownerId);
  return isGodOrSuper;
}

module.exports = {
  sessions,
  createSession,
  sessionEmit,
  getSession,
  scheduleCleanup,
  canAccessSession,
};
