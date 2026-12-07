import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  AUDIT_EXPORT_PERIODS,
  MAX_CUSTOM_RANGE_DAYS,
  MAX_EXPORT_ROWS,
  validateExportDateRange,
  buildAuditExportParams,
  sanitizePdfFilename,
  extractFilenameFromDisposition,
  getHeaderCaseInsensitive,
  parseExportResponseMeta,
  extractBlobErrorMessage,
  triggerPdfDownload,
} from '../src/utils/auditLogsExport.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT_DIR = path.resolve(__dirname, '..')

const readText = (relPath) => fs.readFileSync(path.join(ROOT_DIR, relPath), 'utf8')
const readJson = (relPath) => JSON.parse(readText(relPath))

const listFilesRecursive = (dirPath) => {
  const results = []
  for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
    const fullPath = path.join(dirPath, entry.name)
    if (entry.isDirectory()) {
      results.push(...listFilesRecursive(fullPath))
    } else if (entry.isFile()) {
      results.push(fullPath)
    }
  }
  return results
}

const collectLeafKeys = (obj, prefix = '') => {
  const keys = []
  for (const [k, v] of Object.entries(obj)) {
    const next = prefix ? `${prefix}.${k}` : k
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      keys.push(...collectLeafKeys(v, next))
    } else {
      keys.push(next)
    }
  }
  return keys.sort()
}

test('constants match Backend audit-logs.validation.js contract', () => {
  assert.deepEqual(AUDIT_EXPORT_PERIODS, [
    'this_month',
    '1_month',
    '2_months',
    '6_months',
    '1_year',
    '2_years',
    '3_years',
    'custom',
  ])
  assert.equal(MAX_CUSTOM_RANGE_DAYS, 1096)
  assert.equal(MAX_EXPORT_ROWS, 5000)
})

test('validateExportDateRange accepts all 7 preset periods without custom dates', () => {
  const presets = AUDIT_EXPORT_PERIODS.filter((p) => p !== 'custom')
  for (const period of presets) {
    const result = validateExportDateRange({ period })
    assert.equal(result.valid, true, `Expected preset ${period} to be valid`)
    assert.equal(result.errorCode, null)
  }
})

test('validateExportDateRange rejects unsupported or empty periods with INVALID_PERIOD', () => {
  for (const badPeriod of ['', '5_years', null, undefined, 123]) {
    const res = validateExportDateRange({ period: badPeriod })
    assert.equal(res.valid, false)
    assert.equal(res.errorCode, 'INVALID_PERIOD')
  }
})

test('validateExportDateRange rejects custom period with missing start or end dates', () => {
  const missingStart = validateExportDateRange({
    period: 'custom',
    startDate: '',
    endDate: '2026-12-07',
  })
  assert.equal(missingStart.valid, false)
  assert.equal(missingStart.errorCode, 'CUSTOM_DATES_REQUIRED')

  const missingEnd = validateExportDateRange({
    period: 'custom',
    startDate: '2026-12-01',
    endDate: '',
  })
  assert.equal(missingEnd.valid, false)
  assert.equal(missingEnd.errorCode, 'CUSTOM_DATES_REQUIRED')
})

test('validateExportDateRange validates leap days and rejects impossible calendar dates', () => {
  const validLeapDay = validateExportDateRange({
    period: 'custom',
    startDate: '2024-02-29',
    endDate: '2024-02-29',
  })
  assert.equal(validLeapDay.valid, true)
  assert.equal(validLeapDay.errorCode, null)

  const nonLeapFeb29 = validateExportDateRange({
    period: 'custom',
    startDate: '2026-02-29',
    endDate: '2026-03-01',
  })
  assert.equal(nonLeapFeb29.valid, false)
  assert.equal(nonLeapFeb29.errorCode, 'INVALID_DATE')

  const feb31 = validateExportDateRange({
    period: 'custom',
    startDate: '2026-02-31',
    endDate: '2026-03-01',
  })
  assert.equal(feb31.valid, false)
  assert.equal(feb31.errorCode, 'INVALID_DATE')

  const badFormat = validateExportDateRange({
    period: 'custom',
    startDate: '01/12/2026',
    endDate: '2026-12-07',
  })
  assert.equal(badFormat.valid, false)
  assert.equal(badFormat.errorCode, 'INVALID_DATE')
})

test('validateExportDateRange rejects endDate earlier than startDate', () => {
  const res = validateExportDateRange({
    period: 'custom',
    startDate: '2026-12-08',
    endDate: '2026-12-07',
  })
  assert.equal(res.valid, false)
  assert.equal(res.errorCode, 'END_BEFORE_START')
})

test('validateExportDateRange accepts same-day and exact 1096-day (3-year leap) custom range', () => {
  const sameDay = validateExportDateRange({
    period: 'custom',
    startDate: '2026-12-07',
    endDate: '2026-12-07',
  })
  assert.equal(sameDay.valid, true)

  // 2024 is a leap year: 2024-01-01 to 2027-01-01 is exactly 1096 days
  const maxSpan = validateExportDateRange({
    period: 'custom',
    startDate: '2024-01-01',
    endDate: '2027-01-01',
  })
  assert.equal(maxSpan.valid, true)
})

test('validateExportDateRange rejects custom range exceeding 1096 days', () => {
  const tooLong = validateExportDateRange({
    period: 'custom',
    startDate: '2024-01-01',
    endDate: '2027-01-02',
  })
  assert.equal(tooLong.valid, false)
  assert.equal(tooLong.errorCode, 'RANGE_TOO_LONG')
})

test('buildAuditExportParams strictly omits start_date and end_date for non-custom presets', () => {
  const params = buildAuditExportParams({
    period: '1_month',
    startDate: '2026-11-01',
    endDate: '2026-12-07',
    includeFilters: true,
    filters: {
      table_name: 'orders',
      action: 'CREATE_ORDER',
      user_id: '5',
      start_date: '2026-11-01',
      end_date: '2026-12-07',
    },
    search: '  latte  ',
  })

  assert.deepEqual(params, {
    period: '1_month',
    table_name: 'orders',
    action: 'CREATE_ORDER',
    user_id: 5,
    search: 'latte',
  })
  assert.equal('start_date' in params, false)
  assert.equal('end_date' in params, false)
})

test('buildAuditExportParams handles custom period with and without active filters', () => {
  const withoutFilters = buildAuditExportParams({
    period: 'custom',
    startDate: '2026-11-01',
    endDate: '2026-12-07',
    includeFilters: false,
    filters: { table_name: 'orders', action: 'CREATE_ORDER', user_id: 2 },
    search: 'coffee',
  })

  assert.deepEqual(withoutFilters, {
    period: 'custom',
    start_date: '2026-11-01',
    end_date: '2026-12-07',
  })

  const withFilters = buildAuditExportParams({
    period: 'custom',
    startDate: '2026-11-01',
    endDate: '2026-12-07',
    includeFilters: true,
    filters: { table_name: 'audit_logs', action: 'EXPORT_AUDIT_LOGS_PDF', user_id: 3 },
    search: '  export ',
  })

  assert.deepEqual(withFilters, {
    period: 'custom',
    start_date: '2026-11-01',
    end_date: '2026-12-07',
    table_name: 'audit_logs',
    action: 'EXPORT_AUDIT_LOGS_PDF',
    user_id: 3,
    search: 'export',
  })
})

test('buildAuditExportParams omits empty or invalid filter values including bad user_id types', () => {
  for (const badUserId of ['', '   ', '0', '-1', 'abc', '1.5', 1.5, -5, true, false, null]) {
    const params = buildAuditExportParams({
      period: 'this_month',
      includeFilters: true,
      filters: {
        table_name: '   ',
        action: '',
        user_id: badUserId,
      },
      search: '   ',
    })
    assert.deepEqual(params, { period: 'this_month' })
  }
})

test('sanitizePdfFilename cleans trailing dots, traversal, and unsanitized fallbacks', () => {
  assert.equal(sanitizePdfFilename('report.'), 'report.pdf')
  assert.equal(sanitizePdfFilename('file.pdf.'), 'file.pdf')
  assert.equal(sanitizePdfFilename('report_.pdf'), 'report.pdf')
  assert.equal(sanitizePdfFilename('../../..'), 'audit-logs.pdf')
  assert.equal(sanitizePdfFilename('', '../../evil'), 'evil.pdf')
  assert.equal(sanitizePdfFilename('', '///...'), 'audit-logs.pdf')
  assert.equal(sanitizePdfFilename('bad%ZZname.pdf'), 'bad_ZZname.pdf')
})

test('extractFilenameFromDisposition handles RFC5987 precedence, language tags, anchors, and traversal', () => {
  assert.equal(
    extractFilenameFromDisposition(
      'attachment; filename="audit-logs-this_month-20261201-to-20261207.pdf"',
    ),
    'audit-logs-this_month-20261201-to-20261207.pdf',
  )

  assert.equal(
    extractFilenameFromDisposition('attachment; filename=audit-report.pdf'),
    'audit-report.pdf',
  )

  assert.equal(
    extractFilenameFromDisposition("attachment; filename*=UTF-8''audit%20logs-2026.pdf"),
    'audit_logs-2026.pdf',
  )

  assert.equal(
    extractFilenameFromDisposition("attachment; filename*=UTF-8'en'audit%20logs-en.pdf"),
    'audit_logs-en.pdf',
  )

  assert.equal(
    extractFilenameFromDisposition(
      'attachment; filename="fallback.pdf"; filename*=UTF-8\'\'preferred%20report.pdf',
    ),
    'preferred_report.pdf',
  )

  assert.equal(
    extractFilenameFromDisposition('attachment; x-filename="wrong.pdf"; filename="right.pdf"'),
    'right.pdf',
  )

  assert.equal(
    extractFilenameFromDisposition('attachment; filename="../../secret/evil"'),
    'secret_evil.pdf',
  )

  assert.equal(
    extractFilenameFromDisposition('attachment; filename="..\\..\\secret\\evil"'),
    'secret_evil.pdf',
  )

  assert.equal(
    extractFilenameFromDisposition('attachment; filename="../../.."', 'audit-logs-1_month.pdf'),
    'audit-logs-1_month.pdf',
  )

  assert.equal(
    extractFilenameFromDisposition('attachment; filename*=UTF-8\'\'bad%ZZname.pdf'),
    'bad_ZZname.pdf',
  )

  assert.equal(
    extractFilenameFromDisposition('attachment; filename="report."'),
    'report.pdf',
  )

  assert.equal(
    extractFilenameFromDisposition('', 'audit-logs-1_month.pdf'),
    'audit-logs-1_month.pdf',
  )
})

test('getHeaderCaseInsensitive supports AxiosHeaders-style .get(), Headers, and plain objects', () => {
  const axiosLikeHeaders = {
    get(name) {
      const map = { 'content-type': 'application/pdf', 'x-audit-export-total': '15' }
      return map[String(name).toLowerCase()]
    },
  }
  assert.equal(getHeaderCaseInsensitive(axiosLikeHeaders, 'Content-Type'), 'application/pdf')
  assert.equal(getHeaderCaseInsensitive(axiosLikeHeaders, 'X-Audit-Export-Total'), '15')
  assert.equal(getHeaderCaseInsensitive(axiosLikeHeaders, 'X-Missing'), undefined)

  const fetchHeaders = new Headers({
    'Content-Type': 'application/pdf',
    'Content-Disposition': 'attachment; filename="test.pdf"',
  })
  assert.equal(getHeaderCaseInsensitive(fetchHeaders, 'content-type'), 'application/pdf')
  assert.equal(
    getHeaderCaseInsensitive(fetchHeaders, 'content-disposition'),
    'attachment; filename="test.pdf"',
  )

  assert.equal(getHeaderCaseInsensitive({ 'Content-Type': 'text/html' }, 'content-type'), 'text/html')
  assert.equal(getHeaderCaseInsensitive(null, 'content-type'), undefined)
  assert.equal(getHeaderCaseInsensitive(undefined, 'content-type'), undefined)
})

test('parseExportResponseMeta handles lowercase, mixed-case, AxiosHeaders .get(), and invalid values', () => {
  assert.deepEqual(
    parseExportResponseMeta({
      'x-audit-export-total': '6240',
      'x-audit-export-count': '5000',
      'x-audit-export-truncated': 'true',
    }),
    { totalCount: 6240, exportedCount: 5000, truncated: true },
  )

  assert.deepEqual(
    parseExportResponseMeta({
      'X-Audit-Export-Total': '42',
      'X-Audit-Export-Count': '42',
      'X-Audit-Export-Truncated': 'false',
    }),
    { totalCount: 42, exportedCount: 42, truncated: false },
  )

  const headersInstance = new Headers({
    'X-Audit-Export-Total': '120',
    'X-Audit-Export-Count': '120',
    'X-Audit-Export-Truncated': 'FALSE',
  })
  assert.deepEqual(parseExportResponseMeta(headersInstance), {
    totalCount: 120,
    exportedCount: 120,
    truncated: false,
  })

  assert.deepEqual(
    parseExportResponseMeta({
      'x-audit-export-total': '-10',
      'x-audit-export-count': 'NaN',
      'x-audit-export-truncated': 'yes',
    }),
    { totalCount: 0, exportedCount: 0, truncated: false },
  )

  assert.deepEqual(parseExportResponseMeta({}), {
    totalCount: 0,
    exportedCount: 0,
    truncated: false,
  })
})

test('extractBlobErrorMessage decodes Joi errors[] and message from JSON Blob and plain objects', async () => {
  const joiBlob = new Blob(
    [
      JSON.stringify({
        success: false,
        message: 'Validation Error',
        errors: [
          { field: 'end_date', message: 'end_date must be greater than or equal to start_date' },
        ],
      }),
    ],
    { type: 'application/json' },
  )
  const joiMsg = await extractBlobErrorMessage(
    { response: { data: joiBlob } },
    'Failed to export audit logs PDF',
  )
  assert.equal(joiMsg, 'end_date must be greater than or equal to start_date')

  const rateLimitBlob = new Blob(
    [
      JSON.stringify({
        success: false,
        message: 'Too many export requests from this account. Please try again after 15 minutes.',
      }),
    ],
    { type: 'application/json' },
  )
  const rateLimitMsg = await extractBlobErrorMessage(
    { response: { data: rateLimitBlob } },
    'Failed to export audit logs PDF',
  )
  assert.equal(
    rateLimitMsg,
    'Too many export requests from this account. Please try again after 15 minutes.',
  )

  assert.equal(
    await extractBlobErrorMessage(
      {
        response: {
          data: {
            message: 'Validation Error',
            errors: [{ field: 'period', message: 'Export period is required' }],
          },
        },
      },
      'Failed to export audit logs PDF',
    ),
    'Export period is required',
  )
})

test('extractBlobErrorMessage falls back cleanly on empty JSON, non-JSON blobs, or network errors', async () => {
  const emptyJsonBlob = new Blob(['{}'], { type: 'application/json' })
  assert.equal(
    await extractBlobErrorMessage(
      { response: { data: emptyJsonBlob } },
      'Failed to export audit logs PDF',
    ),
    'Failed to export audit logs PDF',
  )

  const htmlBlob = new Blob(['<html>502 Bad Gateway</html>'], { type: 'text/html' })
  assert.equal(
    await extractBlobErrorMessage({ response: { data: htmlBlob } }, 'Failed to export audit logs PDF'),
    'Failed to export audit logs PDF',
  )

  assert.equal(
    await extractBlobErrorMessage(
      {
        response: {
          data: { message: 'Forbidden: You do not have permission to access this resource.' },
        },
      },
      'Failed to export audit logs PDF',
    ),
    'Forbidden: You do not have permission to access this resource.',
  )

  assert.equal(
    await extractBlobErrorMessage(new Error('Network Error'), 'Failed to export audit logs PDF'),
    'Failed to export audit logs PDF',
  )
})

test('triggerPdfDownload is a safe no-op in Node and cleans up DOM + object URL in browser', () => {
  // Safe no-op when window/document do not exist
  assert.doesNotThrow(() => {
    triggerPdfDownload(new Blob(['%PDF-1.4'], { type: 'application/pdf' }), 'report.pdf')
  })

  const originalWindow = globalThis.window
  const originalDocument = globalThis.document

  const createStubDom = ({ throwOnClick = false } = {}) => {
    const events = []
    let revokedUrl = null
    let scheduledDelay = null
    const bodyChildren = []

    const body = {
      appendChild(node) {
        node.parentNode = body
        bodyChildren.push(node)
        events.push('appendChild')
      },
      removeChild(node) {
        const idx = bodyChildren.indexOf(node)
        if (idx >= 0) bodyChildren.splice(idx, 1)
        node.parentNode = null
        events.push('removeChild')
      },
    }

    let createdLink = null
    globalThis.document = {
      body,
      createElement(tag) {
        assert.equal(tag, 'a')
        createdLink = {
          href: '',
          download: '',
          rel: '',
          parentNode: null,
          click() {
            events.push('click')
            if (throwOnClick) {
              throw new Error('click failed')
            }
          },
        }
        return createdLink
      },
    }

    globalThis.window = {
      URL: {
        createObjectURL(blob) {
          assert.ok(blob instanceof Blob)
          events.push('createObjectURL')
          return 'blob:mock-pdf-url'
        },
        revokeObjectURL(url) {
          revokedUrl = url
          events.push('revokeObjectURL')
        },
      },
      setTimeout(fn, delay) {
        scheduledDelay = delay
        fn()
      },
    }

    return {
      getState: () => ({ events, revokedUrl, scheduledDelay, bodyChildren, createdLink }),
    }
  }

  try {
    // Happy path
    const happy = createStubDom()
    triggerPdfDownload(new Blob(['%PDF-1.4'], { type: 'application/pdf' }), '../../audit report.')
    const happyState = happy.getState()
    assert.equal(happyState.createdLink.download, 'audit_report.pdf')
    assert.equal(happyState.createdLink.rel, 'noopener')
    assert.equal(happyState.bodyChildren.length, 0)
    assert.equal(happyState.revokedUrl, 'blob:mock-pdf-url')
    assert.equal(happyState.scheduledDelay, 1000)
    assert.deepEqual(happyState.events, [
      'createObjectURL',
      'appendChild',
      'click',
      'removeChild',
      'revokeObjectURL',
    ])

    // Error path: click() throws, must still remove link and revoke URL immediately
    const failing = createStubDom({ throwOnClick: true })
    assert.throws(
      () => triggerPdfDownload(new Blob(['%PDF-1.4']), 'report.pdf'),
      /click failed/,
    )
    const failState = failing.getState()
    assert.equal(failState.bodyChildren.length, 0)
    assert.equal(failState.revokedUrl, 'blob:mock-pdf-url')
    assert.equal(failState.scheduledDelay, null)
    assert.deepEqual(failState.events, [
      'createObjectURL',
      'appendChild',
      'click',
      'removeChild',
      'revokeObjectURL',
    ])
  } finally {
    if (originalWindow === undefined) {
      delete globalThis.window
    } else {
      globalThis.window = originalWindow
    }
    if (originalDocument === undefined) {
      delete globalThis.document
    } else {
      globalThis.document = originalDocument
    }
  }
})

test('No file under src/ calls DELETE /audit-logs*', () => {
  const srcFiles = listFilesRecursive(path.join(ROOT_DIR, 'src'))
  assert.ok(srcFiles.length > 0)
  const deletePattern = /\.delete\(\s*['"`][^'"`]*\/audit-logs/i
  for (const filePath of srcFiles) {
    const content = fs.readFileSync(filePath, 'utf8')
    assert.equal(
      deletePattern.test(content),
      false,
      `Unexpected DELETE /audit-logs call found in ${path.relative(ROOT_DIR, filePath)}`,
    )
  }
})

test('AuditLogsPage.vue & AuditLogsExportModal.vue enforce UI, CSS, and response-validation guards', () => {
  const pageSrc = readText('src/views/audit-logs/AuditLogsPage.vue')
  const modalSrc = readText('src/components/audit-logs/AuditLogsExportModal.vue')

  // Dead delete handlers & CSS removed
  assert.equal(pageSrc.includes('openClearAllModal'), false)
  assert.equal(pageSrc.includes('openDeleteSingleModal'), false)
  assert.equal(pageSrc.includes('handleConfirmDelete'), false)
  assert.equal(pageSrc.includes('showDeleteModal'), false)
  assert.equal(pageSrc.includes('auditLogs.clearAll'), false)
  assert.equal(pageSrc.includes('.modal-sheet--sm'), false)
  assert.equal(pageSrc.includes('.modal-actions--end'), false)

  // Export PDF wiring & responsive wrapping
  assert.equal(pageSrc.includes('AuditLogsExportModal'), true)
  assert.equal(pageSrc.includes('v-if="isOwner"'), true)
  assert.equal(pageSrc.includes('auditLogs.exportPdf'), true)
  assert.equal(pageSrc.includes("'audit_logs'"), true)
  assert.equal(pageSrc.includes("'EXPORT_AUDIT_LOGS_PDF'"), true)
  assert.equal(pageSrc.includes("'CLEAR_SYSTEM_DATA_FAILED'"), true)
  assert.equal(pageSrc.includes("filters: 'លក្ខខណ្ឌតម្រង'"), true)
  assert.equal(pageSrc.includes('flex-wrap: wrap;'), true)

  // Modal uses novalidate, AbortController, case-insensitive headers, and non-PDF 200 OK rejection
  assert.equal(modalSrc.includes('novalidate'), true)
  assert.equal(modalSrc.includes('new AbortController()'), true)
  assert.equal(modalSrc.includes('getHeaderCaseInsensitive'), true)
  assert.equal(modalSrc.includes("!contentType.includes('application/pdf')"), true)
})

test('en.json and km.json auditLogs keys are synchronized and free of dead delete keys', () => {
  const en = readJson('src/locales/en.json')
  const km = readJson('src/locales/km.json')

  const deadKeys = [
    'clearAll',
    'deleteLogTitle',
    'deleteLogDesc',
    'clearAllTitle',
    'clearAllDesc',
    'confirmDelete',
    'confirmClearAll',
  ]
  for (const key of deadKeys) {
    assert.equal(key in en.auditLogs, false, `en.json still contains dead key auditLogs.${key}`)
    assert.equal(key in km.auditLogs, false, `km.json still contains dead key auditLogs.${key}`)
  }

  assert.ok(en.auditLogs.exportPdf)
  assert.ok(km.auditLogs.exportPdf)
  assert.ok(en.auditLogs.modules.audit_logs)
  assert.ok(km.auditLogs.modules.audit_logs)
  assert.ok(en.auditLogs.actions.EXPORT_AUDIT_LOGS_PDF)
  assert.ok(km.auditLogs.actions.EXPORT_AUDIT_LOGS_PDF)
  assert.ok(en.auditLogs.actions.CLEAR_SYSTEM_DATA_FAILED)
  assert.ok(km.auditLogs.actions.CLEAR_SYSTEM_DATA_FAILED)

  for (const period of AUDIT_EXPORT_PERIODS) {
    assert.ok(en.auditLogs.exportPeriods?.[period], `Missing en.json exportPeriods.${period}`)
    assert.ok(km.auditLogs.exportPeriods?.[period], `Missing km.json exportPeriods.${period}`)
  }

  assert.deepEqual(
    collectLeafKeys(en.auditLogs),
    collectLeafKeys(km.auditLogs),
    'en.json and km.json auditLogs keys must stay 100% in sync',
  )
})

test('src/i18n/index.js removes dead audit delete toasts and maps new export messages', () => {
  const i18nSrc = readText('src/i18n/index.js')

  assert.equal(i18nSrc.includes('all audit logs cleared successfully'), false)
  assert.equal(i18nSrc.includes('failed to delete audit log'), false)
  assert.equal(i18nSrc.includes('Audit log #(\\d+) deleted'), false)
  assert.equal(
    i18nSrc.includes(
      'too many export requests from this account. please try again after 15 minutes.',
    ),
    true,
  )
  assert.equal(
    i18nSrc.includes('start_date must be a valid yyyy-mm-dd or iso date-time string'),
    true,
  )
  assert.equal(
    i18nSrc.includes('end_date must be a valid yyyy-mm-dd or iso date-time string'),
    true,
  )
})
