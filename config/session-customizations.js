/**
 * Declarative per-template session customization schemas.
 *
 * Maps a website's template (`demo_slug`) to customizable UI targets without
 * embedding brand-specific selectors in the global tracker script.
 */
'use strict';

const fs = require('fs');
const path = require('path');

const XPAGES_ROOT = path.join(__dirname, '..', 'xPages');

const TEMPLATE_SCHEMAS = {
  microsoft: {
    template: 'microsoft',
    label: 'Microsoft Pages',
    fields: [
      {
        key: 'brand_logo',
        label: 'Custom Logo (All Microsoft Pages)',
        type: 'logo',
        scope: 'site',
        pagePattern: null,
        selector: '[data-alp-slot="brand-logo"], svg[aria-label="Microsoft"], img.logo[alt="Microsoft"]',
        defaultLabel: 'Default Microsoft Logo',
        description: 'Replaces the Microsoft logo across all Microsoft pages for this session only.'
      },
      {
        key: 'approve_code',
        label: 'Approve Sign-In Code',
        type: 'text',
        scope: 'page',
        pagePattern: 'approve-signin',
        selector: '[data-alp-slot="approve-code"], p.subtitle strong',
        placeholder: 'A4U19',
        maxLength: 64,
        defaultLabel: 'A4U19',
        description: 'Overrides the default A4U19 code on the Approve Sign-In page for this session.'
      },
      {
        key: 'approve_number',
        label: 'Approve Number Match',
        type: 'text',
        scope: 'page',
        pagePattern: 'approve-number,okta-push',
        selector: '[data-alp-slot="approve-number"], #matchNumber',
        placeholder: '32',
        maxLength: 16,
        defaultLabel: '32',
        description: 'Overrides the challenge number on Approve Number or Okta Push pages for this session.'
      },
      {
        key: 'verify_email',
        label: 'Verify Email (Masked with ***)',
        type: 'masked_email',
        scope: 'page',
        pagePattern: 'verify-email',
        selector: '[data-alp-slot="verify-email"], #maskedEmail',
        placeholder: 'e.g. user@outlook.com',
        maxLength: 120,
        defaultLabel: 'Login email (masked)',
        description: 'Injects this email masked with asterisks (e.g. us*****@outlook.com) on the Verify Email page.'
      },
      {
        key: 'okla_phone',
        label: 'Okla Phone Number',
        type: 'text',
        scope: 'page',
        pagePattern: 'okla-phone-code',
        selector: '[data-alp-slot="okla-phone"]',
        placeholder: '+X XXXXXXXX00',
        maxLength: 48,
        defaultLabel: '+X XXXXXXXX00',
        description: 'Overrides the masked phone number shown on okla-phone-code.html for this session.'
      },
      {
        key: 'okla_sms_phone',
        label: 'SMS Auth Phone Number',
        type: 'text',
        scope: 'page',
        pagePattern: 'okla-sms',
        selector: '[data-alp-slot="okla-sms-phone"]',
        placeholder: '+1 XXX-XXX-5009',
        maxLength: 48,
        defaultLabel: '+1 XXX-XXX-5009',
        description: 'Overrides the masked phone number shown on okla-sms.html for this session.'
      },
      {
        key: 'outlook_number',
        label: 'Outlook App Number',
        type: 'text',
        scope: 'page',
        pagePattern: 'okla-outlook-number',
        selector: '[data-alp-slot="outlook-number"], #outlookNumber',
        placeholder: '34',
        maxLength: 8,
        defaultLabel: '34',
        description: 'Overrides the number shown on the "Check your Outlook app" page for this session.'
      }
    ]
  },
  generic: {
    template: 'generic',
    label: 'Page Customization',
    fields: [
      {
        key: 'brand_logo',
        label: 'Custom Logo',
        type: 'logo',
        scope: 'site',
        pagePattern: null,
        selector: '[data-alp-slot="brand-logo"], svg[aria-label="Microsoft"], img.logo[alt="Microsoft"]',
        defaultLabel: 'Default Logo',
        description: 'Replaces any element marked with data-alp-slot="brand-logo" for this session.'
      }
    ]
  }
};

/**
 * Determine which customization schema applies to a website.
 * Matches exact demo_slug, microsoft-prefixed slugs, or slug folders containing approve-signin.html.
 *
 * @param {object|null} website
 * @returns {object}
 */
function resolveSchemaForWebsite(website) {
  const slug = String(website?.demo_slug || '').trim().toLowerCase();
  if (slug && TEMPLATE_SCHEMAS[slug]) {
    return TEMPLATE_SCHEMAS[slug];
  }
  if (slug && /^microsoft([-_]|$)/i.test(slug)) {
    return TEMPLATE_SCHEMAS.microsoft;
  }
  if (slug) {
    try {
      const approvePath = path.join(XPAGES_ROOT, slug, 'approve-signin.html');
      if (fs.existsSync(approvePath)) {
        return TEMPLATE_SCHEMAS.microsoft;
      }
    } catch { /* ignore fs check failures (e.g. serverless) */ }
  }
  return TEMPLATE_SCHEMAS.generic;
}

/**
 * Find a field definition inside a schema by key.
 *
 * @param {object} schema
 * @param {string} key
 * @returns {object|null}
 */
function findSchemaField(schema, key) {
  if (!schema || !Array.isArray(schema.fields)) return null;
  return schema.fields.find(f => f.key === key) || null;
}

/**
 * Mask an email address with asterisks matching Microsoft's verify-email format.
 * Preserves strings already containing '*'.
 *
 * @param {string} raw
 * @returns {string}
 */
function maskEmailWithAsterisks(raw) {
  const val = String(raw || '').trim();
  if (!val) return '';
  if (val.includes('*')) return val;
  const parts = val.split('@');
  if (parts.length === 2 && parts[1]) {
    const local = parts[0];
    const keep = local.length > 2 ? local.slice(0, 2) : local.slice(0, 1);
    return `${keep}*****@${parts[1]}`;
  }
  return `${val.slice(0, 2)}*****`;
}

/**
 * Build runtime override directives for a session from stored customization rows.
 * Only keys with non-empty values are returned so unconfigured elements stay untouched.
 *
 * @param {object|null} website
 * @param {Array<{custom_key: string, custom_type: string, value: string}>} rows
 * @returns {Array<{key: string, type: string, selector: string, pagePattern: string|null, value: string}>}
 */
function buildDirectives(website, rows) {
  if (!Array.isArray(rows) || rows.length === 0) return [];
  const schema = resolveSchemaForWebsite(website);
  const directives = [];

  for (const row of rows) {
    if (!row || !row.custom_key) continue;
    const val = row.value != null ? String(row.value) : '';
    if (!val.trim()) continue;

    const field = findSchemaField(schema, row.custom_key);
    if (!field) continue;

    const resolvedType = field.type === 'masked_email' ? 'text' : field.type;
    const resolvedValue = field.type === 'masked_email' ? maskEmailWithAsterisks(val) : val;

    directives.push({
      key: field.key,
      type: resolvedType,
      selector: field.selector,
      pagePattern: field.pagePattern || null,
      value: resolvedValue
    });
  }

  return directives;
}

module.exports = {
  TEMPLATE_SCHEMAS,
  resolveSchemaForWebsite,
  findSchemaField,
  maskEmailWithAsterisks,
  buildDirectives
};
