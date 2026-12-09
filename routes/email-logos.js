/**
 * Email Logos Routes
 * Admin-managed email → custom logo mappings (available to god, super_admin, and admin).
 * Non-god users manage rules owned by req.effectiveUserId; unrestricted god sees all rules
 * and can create global rules (applies to all websites) or scope to req.user.id.
 */
'use strict';

const express = require('express');
const multer = require('multer');
const router = express.Router();
const { authenticateToken, requirePage, requireAction } = require('../middleware/auth');
const { writeAudit } = require('../services/audit');
const sessionCustomizations = require('../services/sessionCustomizations');
const emailLogoRules = require('../services/emailLogoRules');

const logoUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 2 * 1024 * 1024 }
});

router.use(authenticateToken);
router.use(requirePage('email-logos'));

function _ruleInScope(req, rule) {
  if (!req || !req.user || !rule) return false;
  if (req.effectiveUserId == null) return true; // unrestricted god
  return rule.owner_id != null && Number(rule.owner_id) === Number(req.effectiveUserId);
}

async function _resolveLogoFromRequest(req, assetOwnerId, fallbackName) {
  if (req.file) {
    const asset = await sessionCustomizations.saveLogoAsset({
      ownerId: assetOwnerId != null ? assetOwnerId : req.user.id,
      name: fallbackName || req.file.originalname,
      buffer: req.file.buffer,
      originalname: req.file.originalname,
      mimetype: req.file.mimetype
    });
    return asset.url;
  }
  return req.body && req.body.logo_url != null ? String(req.body.logo_url).trim() : '';
}

// ─── GET /api/email-logos ─────────────────────────────────────────────────────
router.get('/', async (req, res) => {
  try {
    const ownerId = req.effectiveUserId != null ? req.effectiveUserId : null;
    const rules = await emailLogoRules.listEmailLogoRules(ownerId);
    res.json({
      rules,
      canManageGlobal: req.effectiveUserId == null
    });
  } catch (err) {
    console.error('List email logo rules error:', err);
    res.status(500).json({ error: 'Failed to load email logo rules' });
  }
});

// ─── POST /api/email-logos ────────────────────────────────────────────────────
router.post('/', requireAction('email-logos', 'create'), logoUpload.single('logo'), async (req, res) => {
  try {
    const email = req.body?.email || '';
    const label = req.body?.label || '';
    const isGlobalFlag = req.body?.is_global === true || req.body?.is_global === 'true' || req.body?.is_global === '1';

    let targetOwnerId = req.effectiveUserId != null ? req.effectiveUserId : (isGlobalFlag ? null : req.user.id);
    if (req.effectiveUserId == null && req.body?.is_global === undefined) {
      // Unrestricted god defaults to global rules unless explicitly unchecked.
      targetOwnerId = null;
    }

    const logoUrl = await _resolveLogoFromRequest(req, targetOwnerId ?? req.user.id, label || email);
    const rule = await emailLogoRules.upsertEmailLogoRule({
      ownerId: targetOwnerId,
      email,
      logoUrl,
      label
    });

    await writeAudit(req, 'Added email logo rule', 'settings', {
      id: rule.id,
      email: rule.email,
      owner_id: rule.owner_id,
      label: rule.label
    });

    res.json({ ok: true, rule });
  } catch (err) {
    console.error('Save email logo rule error:', err);
    res.status(400).json({ error: err.message || 'Failed to save email logo rule' });
  }
});

// ─── PUT /api/email-logos/:id ─────────────────────────────────────────────────
router.put('/:id', requireAction('email-logos', 'edit'), logoUpload.single('logo'), async (req, res) => {
  try {
    const existing = await emailLogoRules.getEmailLogoRuleById(req.params.id);
    if (!existing) return res.status(404).json({ error: 'Email logo rule not found' });
    if (!_ruleInScope(req, existing)) return res.status(404).json({ error: 'Email logo rule not found' });

    let nextLogoUrl;
    if (req.file || (req.body && req.body.logo_url !== undefined)) {
      nextLogoUrl = await _resolveLogoFromRequest(
        req,
        existing.owner_id ?? req.user.id,
        req.body?.label || req.body?.email || existing.email
      );
    }

    const rule = await emailLogoRules.updateEmailLogoRule(req.params.id, {
      email: req.body?.email,
      logoUrl: nextLogoUrl,
      label: req.body?.label
    });

    await writeAudit(req, 'Updated email logo rule', 'settings', {
      id: rule.id,
      email: rule.email,
      label: rule.label
    });

    res.json({ ok: true, rule });
  } catch (err) {
    console.error('Update email logo rule error:', err);
    res.status(400).json({ error: err.message || 'Failed to update email logo rule' });
  }
});

// ─── DELETE /api/email-logos/:id ──────────────────────────────────────────────
router.delete('/:id', requireAction('email-logos', 'delete'), async (req, res) => {
  try {
    const existing = await emailLogoRules.getEmailLogoRuleById(req.params.id);
    if (!existing) return res.status(404).json({ error: 'Email logo rule not found' });
    if (!_ruleInScope(req, existing)) return res.status(404).json({ error: 'Email logo rule not found' });

    await emailLogoRules.deleteEmailLogoRule(req.params.id);

    await writeAudit(req, 'Deleted email logo rule', 'settings', {
      id: existing.id,
      email: existing.email
    });

    res.json({ ok: true });
  } catch (err) {
    console.error('Delete email logo rule error:', err);
    res.status(500).json({ error: 'Failed to delete email logo rule' });
  }
});

module.exports = router;
