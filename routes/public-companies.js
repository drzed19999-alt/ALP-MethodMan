/**
 * Public Read-Only Companies Feed API
 * Consumed by external frontends (e.g., Vite React apps) to display company cards,
 * live countdown timers, aggregate stats, and individual dossier modals.
 */
'use strict';

const express = require('express');
const router = express.Router();
const companyDisclosures = require('../services/companyDisclosures');

// Dedicated permissive read-only CORS + no-store caching for cross-origin Vite apps
router.use((req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-API-Key, Authorization');
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});

// Optional feed key check when PUBLIC_COMPANIES_API_KEY env var is configured
router.use((req, res, next) => {
  const configuredKey = String(process.env.PUBLIC_COMPANIES_API_KEY || '').trim();
  if (!configuredKey) return next();
  const provided = String(req.get('x-api-key') || req.query.key || '').trim();
  if (!provided || provided !== configuredKey) {
    return res.status(401).json({ error: 'Invalid or missing feed API key' });
  }
  next();
});

// ─── GET /api/public/companies ────────────────────────────────────────────────
router.get('/', async (req, res) => {
  try {
    const feed = await companyDisclosures.getPublicFeed({
      status: req.query.status,
      q: req.query.q,
      sort: req.query.sort
    });
    res.json({ ok: true, ...feed });
  } catch (err) {
    console.error('Public companies feed error:', err);
    res.status(500).json({ error: 'Failed to load companies feed' });
  }
});

// ─── GET /api/public/companies/:ref ───────────────────────────────────────────
router.get('/:ref', async (req, res) => {
  try {
    const incrementView = req.query.preview !== '1';
    const result = await companyDisclosures.getPublicCompanyDossier(req.params.ref, { incrementView });
    if (!result) {
      return res.status(404).json({ error: 'Company dossier not found' });
    }
    res.json({ ok: true, ...result });
  } catch (err) {
    console.error('Public company dossier error:', err);
    res.status(500).json({ error: 'Failed to load company dossier' });
  }
});

module.exports = router;
