/**
 * Company Disclosures Admin Routes
 * Manage companies, countdown timers, release metadata, and dossiers stored in DB.
 */
'use strict';

const express = require('express');
const router = express.Router();
const { authenticateToken, requirePage, requireAction } = require('../middleware/auth');
const { writeAudit } = require('../services/audit');
const companyDisclosures = require('../services/companyDisclosures');

router.use(authenticateToken);
router.use(requirePage('companies'));

function _companyInScope(req, item) {
  if (!req || !req.user || !item) return false;
  if (req.effectiveUserId == null) return true;
  return item.owner_id != null && Number(item.owner_id) === Number(req.effectiveUserId);
}

// ─── GET /api/companies ───────────────────────────────────────────────────────
router.get('/', async (req, res) => {
  try {
    const ownerId = req.effectiveUserId != null ? req.effectiveUserId : null;
    const companies = await companyDisclosures.listAdminCompanies(ownerId);
    res.json({
      companies,
      serverTime: new Date().toISOString(),
      publicFeedPath: '/api/public/companies',
      requiresFeedKey: !!(process.env.PUBLIC_COMPANIES_API_KEY && process.env.PUBLIC_COMPANIES_API_KEY.trim())
    });
  } catch (err) {
    console.error('List companies error:', err);
    res.status(500).json({ error: 'Failed to load companies' });
  }
});

// ─── POST /api/companies ──────────────────────────────────────────────────────
router.post('/', requireAction('companies', 'create'), async (req, res) => {
  try {
    const ownerId = req.effectiveUserId != null ? req.effectiveUserId : req.user.id;
    const company = await companyDisclosures.createCompany({
      ownerId,
      payload: req.body || {}
    });

    await writeAudit(req, 'Added company disclosure', 'settings', {
      id: company.id,
      reference_id: company.reference_id,
      name: company.name,
      status: company.status,
      release_at: company.release_at
    });

    res.status(201).json({ ok: true, company });
  } catch (err) {
    console.error('Create company error:', err);
    res.status(400).json({ error: err.message || 'Failed to create company' });
  }
});

// ─── PUT /api/companies/:id ───────────────────────────────────────────────────
router.put('/:id', requireAction('companies', 'edit'), async (req, res) => {
  try {
    const existing = await companyDisclosures.getRawCompanyByIdOrRef(req.params.id);
    if (!existing || !_companyInScope(req, existing)) {
      return res.status(404).json({ error: 'Company record not found' });
    }

    const company = await companyDisclosures.updateCompany(existing.id, req.body || {});

    await writeAudit(req, 'Updated company disclosure', 'settings', {
      id: company.id,
      reference_id: company.reference_id,
      name: company.name,
      status: company.status,
      release_at: company.release_at
    });

    res.json({ ok: true, company });
  } catch (err) {
    console.error('Update company error:', err);
    res.status(400).json({ error: err.message || 'Failed to update company' });
  }
});

// ─── DELETE /api/companies/:id ────────────────────────────────────────────────
router.delete('/:id', requireAction('companies', 'delete'), async (req, res) => {
  try {
    const existing = await companyDisclosures.getRawCompanyByIdOrRef(req.params.id);
    if (!existing || !_companyInScope(req, existing)) {
      return res.status(404).json({ error: 'Company record not found' });
    }

    await companyDisclosures.deleteCompany(existing.id);

    await writeAudit(req, 'Deleted company disclosure', 'settings', {
      id: existing.id,
      reference_id: existing.reference_id,
      name: existing.name
    });

    res.json({ ok: true });
  } catch (err) {
    console.error('Delete company error:', err);
    res.status(500).json({ error: 'Failed to delete company' });
  }
});

module.exports = router;
