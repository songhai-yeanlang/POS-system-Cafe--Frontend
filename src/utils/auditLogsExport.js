export const AUDIT_EXPORT_PERIODS = Object.freeze([
  'this_month',
  '1_month',
  '2_months',
  '6_months',
  '1_year',
  '2_years',
  '3_years',
  'custom',
])

export const MAX_CUSTOM_RANGE_DAYS = 1096
export const MAX_EXPORT_ROWS = 5000

const VALID_PERIOD_SET = new Set(AUDIT_EXPORT_PERIODS)
const DATE_ONLY_REGEX = /^(\d{4})-(\d{2})-(\d{2})$/
const MS_PER_DAY = 86400000

const daysInMonth = (year, month1To12) => new Date(Date.UTC(year, month1To12, 0)).getUTCDate()

const parseIsoDateOnlyUtcMs = (rawValue) => {
  if (typeof rawValue !== 'string') return null
  const match = DATE_ONLY_REGEX.exec(rawValue.trim())
  if (!match) return null

  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  if (
    year < 1000 ||
    year > 9999 ||
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > daysInMonth(year, month)
  ) {
    return null
  }

  return Date.UTC(year, month - 1, day)
}

export const validateExportDateRange = ({ period, startDate = '', endDate = '' } = {}) => {
  const normalizedPeriod = typeof period === 'string' ? period.trim().toLowerCase() : ''
  if (!VALID_PERIOD_SET.has(normalizedPeriod)) {
    return { valid: false, errorCode: 'INVALID_PERIOD' }
  }

  if (normalizedPeriod !== 'custom') {
    return { valid: true, errorCode: null }
  }

  const cleanStart = typeof startDate === 'string' ? startDate.trim() : ''
  const cleanEnd = typeof endDate === 'string' ? endDate.trim() : ''
  if (!cleanStart || !cleanEnd) {
    return { valid: false, errorCode: 'CUSTOM_DATES_REQUIRED' }
  }

  const startMs = parseIsoDateOnlyUtcMs(cleanStart)
  const endMs = parseIsoDateOnlyUtcMs(cleanEnd)
  if (startMs === null || endMs === null) {
    return { valid: false, errorCode: 'INVALID_DATE' }
  }

  const diffDays = Math.round((endMs - startMs) / MS_PER_DAY)
  if (diffDays < 0) {
    return { valid: false, errorCode: 'END_BEFORE_START' }
  }

  if (diffDays > MAX_CUSTOM_RANGE_DAYS) {
    return { valid: false, errorCode: 'RANGE_TOO_LONG' }
  }

  return { valid: true, errorCode: null }
}

export const buildAuditExportParams = ({
  period,
  startDate = '',
  endDate = '',
  includeFilters = false,
  filters = {},
  search = '',
} = {}) => {
  const normalizedPeriod = typeof period === 'string' ? period.trim().toLowerCase() : ''
  const params = { period: normalizedPeriod }

  if (normalizedPeriod === 'custom') {
    const cleanStart = typeof startDate === 'string' ? startDate.trim() : ''
    const cleanEnd = typeof endDate === 'string' ? endDate.trim() : ''
    if (cleanStart) params.start_date = cleanStart
    if (cleanEnd) params.end_date = cleanEnd
  }

  if (includeFilters) {
    const tableName = typeof filters?.table_name === 'string' ? filters.table_name.trim() : ''
    const action = typeof filters?.action === 'string' ? filters.action.trim() : ''
    const cleanSearch = typeof search === 'string' ? search.trim() : ''
    const rawUserId = filters?.user_id
    const parsedUserId =
      typeof rawUserId === 'number' || (typeof rawUserId === 'string' && rawUserId.trim() !== '')
        ? Number(rawUserId)
        : NaN

    if (tableName) params.table_name = tableName
    if (action) params.action = action
    if (Number.isSafeInteger(parsedUserId) && parsedUserId >= 1) {
      params.user_id = parsedUserId
    }
    if (cleanSearch) params.search = cleanSearch
  }

  return params
}

const sanitizeFilenameValue = (value) => {
  if (typeof value !== 'string' || !value.trim()) {
    return ''
  }

  let decoded = value.trim()
  try {
    decoded = decodeURIComponent(decoded)
  } catch {
    // Keep original string if malformed percent encoding
  }

  const cleaned = decoded
    .replace(/\.{2,}/g, '_')
    .replace(/[^a-zA-Z0-9._-]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^[._-]+/, '')
    .replace(/[._-]+$/, '')

  if (!cleaned) {
    return ''
  }

  if (cleaned.toLowerCase().endsWith('.pdf')) {
    const stem = cleaned.slice(0, -4).replace(/[._-]+$/, '')
    return stem ? `${stem}.pdf` : ''
  }

  return `${cleaned}.pdf`
}

export const sanitizePdfFilename = (rawName, fallback = 'audit-logs.pdf') => {
  const safeFallback = sanitizeFilenameValue(fallback) || 'audit-logs.pdf'
  return sanitizeFilenameValue(rawName) || safeFallback
}

export const extractFilenameFromDisposition = (headerValue, fallback = 'audit-logs.pdf') => {
  if (typeof headerValue !== 'string' || !headerValue.trim()) {
    return sanitizePdfFilename('', fallback)
  }

  const rfc5987Match = /(?:^|[;\s])filename\*\s*=\s*([^;\r\n]+)/i.exec(headerValue)
  if (rfc5987Match && rfc5987Match[1]) {
    const stripped = rfc5987Match[1].trim().replace(/^["']|["']$/g, '')
    const withoutCharset = stripped.replace(/^[a-zA-Z0-9._-]+'[a-zA-Z0-9-]*'/, '')
    return sanitizePdfFilename(withoutCharset, fallback)
  }

  const basicMatch = /(?:^|[;\s])filename\s*=\s*(?:"([^"]+)"|([^;\r\n]+))/i.exec(headerValue)
  const rawFilename = basicMatch?.[1] || basicMatch?.[2] || ''
  return sanitizePdfFilename(rawFilename, fallback)
}

export const getHeaderCaseInsensitive = (headers, targetName) => {
  if (!headers || typeof headers !== 'object' || typeof targetName !== 'string' || !targetName) {
    return undefined
  }
  const lowerTarget = targetName.toLowerCase()
  if (typeof headers.get === 'function') {
    const direct = headers.get(targetName) ?? headers.get(lowerTarget)
    if (direct !== undefined && direct !== null) {
      return direct
    }
  }
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === lowerTarget) {
      return value
    }
  }
  return undefined
}

const parseNonNegativeInt = (raw) => {
  const n = Number(raw)
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : 0
}

export const parseExportResponseMeta = (headers = {}) => {
  const totalRaw = getHeaderCaseInsensitive(headers, 'x-audit-export-total')
  const countRaw = getHeaderCaseInsensitive(headers, 'x-audit-export-count')
  const truncatedRaw = getHeaderCaseInsensitive(headers, 'x-audit-export-truncated')

  return {
    totalCount: parseNonNegativeInt(totalRaw),
    exportedCount: parseNonNegativeInt(countRaw),
    truncated: String(truncatedRaw || '').trim().toLowerCase() === 'true',
  }
}

export const extractBlobErrorMessage = async (
  error,
  fallback = 'Failed to export audit logs PDF',
) => {
  const data = error?.response?.data
  if (!data) {
    return fallback
  }

  if (typeof data.text === 'function') {
    try {
      const text = await data.text()
      const parsed = JSON.parse(text)
      const parsedMsg = parsed?.errors?.[0]?.message || parsed?.message
      if (typeof parsedMsg === 'string' && parsedMsg.trim()) {
        return parsedMsg.trim()
      }
    } catch {
      return fallback
    }
    return fallback
  }

  if (typeof data === 'object') {
    const objMsg = data?.errors?.[0]?.message || data?.message
    if (typeof objMsg === 'string' && objMsg.trim()) {
      return objMsg.trim()
    }
  }

  return fallback
}

export const triggerPdfDownload = (blob, filename) => {
  if (typeof window === 'undefined' || typeof document === 'undefined') return
  const safeName = sanitizePdfFilename(filename)
  const pdfBlob =
    blob instanceof Blob ? blob : new Blob([blob], { type: 'application/pdf' })
  const objectUrl = window.URL.createObjectURL(pdfBlob)
  const link = document.createElement('a')
  link.href = objectUrl
  link.download = safeName
  link.rel = 'noopener'
  let downloadTriggered = false
  try {
    document.body.appendChild(link)
    link.click()
    downloadTriggered = true
  } finally {
    if (link.parentNode) {
      link.parentNode.removeChild(link)
    }
    if (downloadTriggered) {
      window.setTimeout(() => {
        window.URL.revokeObjectURL(objectUrl)
      }, 1000)
    } else {
      window.URL.revokeObjectURL(objectUrl)
    }
  }
}
