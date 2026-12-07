<script setup>
import { computed, onBeforeUnmount, reactive, ref, watch } from 'vue'
import api from '@/api/api'
import { useI18n } from '@/i18n'
import { useToast } from '@/composables/useToast'
import {
  AUDIT_EXPORT_PERIODS,
  buildAuditExportParams,
  extractBlobErrorMessage,
  extractFilenameFromDisposition,
  getHeaderCaseInsensitive,
  parseExportResponseMeta,
  triggerPdfDownload,
  validateExportDateRange,
} from '@/utils/auditLogsExport'

const props = defineProps({
  show: {
    type: Boolean,
    default: false,
  },
  activeFilters: {
    type: Object,
    default: () => ({}),
  },
  searchQuery: {
    type: String,
    default: '',
  },
  filterBadges: {
    type: Array,
    default: () => [],
  },
})

const emit = defineEmits(['close', 'exported'])

const { t } = useI18n()
const toast = useToast()

const isExporting = ref(false)
const validationError = ref('')
let activeExportController = null

const form = reactive({
  period: 'this_month',
  start_date: '',
  end_date: '',
  includeFilters: false,
})

const hasNonDateFilters = computed(() => props.filterBadges.length > 0)

const isCustomPeriod = computed(() => form.period === 'custom')

const periodOptions = computed(() =>
  AUDIT_EXPORT_PERIODS.map((value) => ({
    value,
    label: t(`auditLogs.exportPeriods.${value}`),
  })),
)

const resolveValidationMessage = (errorCode) => {
  switch (errorCode) {
    case 'CUSTOM_DATES_REQUIRED':
      return t('auditLogs.exportCustomDatesRequired')
    case 'INVALID_DATE':
      return t('auditLogs.exportInvalidDate')
    case 'END_BEFORE_START':
      return t('auditLogs.exportEndBeforeStart')
    case 'RANGE_TOO_LONG':
      return t('auditLogs.exportRangeTooLong')
    default:
      return t('auditLogs.exportFailed')
  }
}

const syncInitialForm = () => {
  validationError.value = ''
  const pageStart = props.activeFilters?.start_date || ''
  const pageEnd = props.activeFilters?.end_date || ''

  if (pageStart && pageEnd) {
    form.period = 'custom'
    form.start_date = pageStart
    form.end_date = pageEnd
  } else {
    form.period = 'this_month'
    form.start_date = pageStart
    form.end_date = pageEnd
  }

  form.includeFilters = hasNonDateFilters.value
}

const handleClose = () => {
  if (isExporting.value) return
  emit('close')
}

const handleKeydown = (event) => {
  if (event.key === 'Escape' && props.show && !isExporting.value) {
    emit('close')
  }
}

watch(
  () => props.show,
  (visible) => {
    if (visible) {
      syncInitialForm()
      if (typeof window !== 'undefined') {
        window.addEventListener('keydown', handleKeydown)
      }
    } else if (typeof window !== 'undefined') {
      window.removeEventListener('keydown', handleKeydown)
    }
  },
  { immediate: true },
)

watch(
  () => [form.period, form.start_date, form.end_date],
  () => {
    if (validationError.value) {
      validationError.value = ''
    }
  },
)

onBeforeUnmount(() => {
  activeExportController?.abort()
  activeExportController = null
  if (typeof window !== 'undefined') {
    window.removeEventListener('keydown', handleKeydown)
  }
})

const handleExport = async () => {
  if (isExporting.value) return

  const check = validateExportDateRange({
    period: form.period,
    startDate: form.start_date,
    endDate: form.end_date,
  })
  if (!check.valid) {
    validationError.value = resolveValidationMessage(check.errorCode)
    return
  }

  isExporting.value = true
  validationError.value = ''

  const controller = new AbortController()
  activeExportController = controller

  try {
    const params = buildAuditExportParams({
      period: form.period,
      startDate: form.start_date,
      endDate: form.end_date,
      includeFilters: hasNonDateFilters.value && form.includeFilters,
      filters: props.activeFilters,
      search: props.searchQuery,
    })

    const res = await api.get('/audit-logs/export/pdf', {
      params,
      responseType: 'blob',
      signal: controller.signal,
      headers: {
        Accept: 'application/pdf, application/json',
      },
    })

    const contentType = String(
      getHeaderCaseInsensitive(res.headers, 'content-type') || '',
    ).toLowerCase()
    if (contentType.includes('application/json')) {
      const msg = await extractBlobErrorMessage(
        { response: { data: res.data } },
        t('auditLogs.exportFailed'),
      )
      toast.error(msg)
      return
    }

    if (contentType && !contentType.includes('application/pdf')) {
      toast.error(t('auditLogs.exportFailed'))
      return
    }

    if (!res.data || (typeof res.data.size === 'number' && res.data.size === 0)) {
      toast.error(t('auditLogs.exportFailed'))
      return
    }

    const filename = extractFilenameFromDisposition(
      getHeaderCaseInsensitive(res.headers, 'content-disposition'),
      `audit-logs-${form.period}.pdf`,
    )
    const meta = parseExportResponseMeta(res.headers)

    triggerPdfDownload(res.data, filename)

    if (meta.truncated) {
      toast.warning(
        t('auditLogs.exportTruncatedWarning', {
          count: meta.exportedCount.toLocaleString(),
          total: meta.totalCount.toLocaleString(),
        }),
        6000,
      )
    } else {
      toast.success(
        t('auditLogs.exportSuccess', {
          count: meta.exportedCount.toLocaleString(),
        }),
      )
    }

    emit('exported')
    emit('close')
  } catch (err) {
    if (
      err?.code === 'ERR_CANCELED' ||
      err?.name === 'CanceledError' ||
      err?.name === 'AbortError'
    ) {
      return
    }
    const errMsg = await extractBlobErrorMessage(err, t('auditLogs.exportFailed'))
    toast.error(errMsg)
  } finally {
    if (activeExportController === controller) {
      activeExportController = null
    }
    isExporting.value = false
  }
}
</script>

<template>
  <Teleport to="body">
    <div
      v-if="show"
      class="modal-backdrop-custom"
      role="dialog"
      aria-modal="true"
      aria-labelledby="audit-export-modal-title"
      @click.self="handleClose"
    >
      <div class="modal-sheet export-modal-sheet">
        <div class="modal-head">
          <div>
            <h6 id="audit-export-modal-title" class="modal-heading">
              <i class="bi bi-file-earmark-pdf me-2 text-botanical"></i>
              {{ $t('auditLogs.exportModalTitle') }}
            </h6>
            <p class="export-modal-subtitle mb-0">
              {{ $t('auditLogs.exportModalSubtitle') }}
            </p>
          </div>
          <button
            type="button"
            class="btn-close-quiet"
            :aria-label="$t('common.close')"
            :disabled="isExporting"
            @click="handleClose"
          >
            <i class="bi bi-x-lg"></i>
          </button>
        </div>

        <form class="export-modal-form" novalidate @submit.prevent="handleExport">
          <div class="modal-body-scroll">
            <!-- Period Preset Selector -->
            <div class="export-section">
              <div class="export-section__label">{{ $t('auditLogs.exportPeriodLabel') }}</div>
              <div class="period-grid" role="group" :aria-label="$t('auditLogs.exportPeriodLabel')">
                <button
                  v-for="opt in periodOptions"
                  :key="opt.value"
                  type="button"
                  class="period-option"
                  :class="{ 'is-active': form.period === opt.value }"
                  :aria-pressed="form.period === opt.value"
                  :disabled="isExporting"
                  @click="form.period = opt.value"
                >
                  <span class="period-option__label">{{ opt.label }}</span>
                  <i
                    class="bi period-option__icon"
                    :class="form.period === opt.value ? 'bi-check-circle-fill' : 'bi-circle'"
                    aria-hidden="true"
                  ></i>
                </button>
              </div>
            </div>

            <!-- Custom Date Range Inputs -->
            <div v-if="isCustomPeriod" class="export-section export-custom-box">
              <div class="export-section__label">{{ $t('auditLogs.exportCustomRangeLabel') }}</div>
              <div class="custom-date-grid">
                <div class="custom-date-field">
                  <label for="audit-export-start-date" class="custom-date-label">
                    {{ $t('auditLogs.exportStartDate') }}
                  </label>
                  <input
                    id="audit-export-start-date"
                    v-model="form.start_date"
                    type="date"
                    class="filter-input custom-date-input"
                    aria-required="true"
                    :disabled="isExporting"
                  />
                </div>
                <div class="custom-date-field">
                  <label for="audit-export-end-date" class="custom-date-label">
                    {{ $t('auditLogs.exportEndDate') }}
                  </label>
                  <input
                    id="audit-export-end-date"
                    v-model="form.end_date"
                    type="date"
                    class="filter-input custom-date-input"
                    :min="form.start_date || undefined"
                    aria-required="true"
                    :disabled="isExporting"
                  />
                </div>
              </div>
              <p class="export-hint mb-0">{{ $t('auditLogs.exportCustomHint') }}</p>
            </div>

            <!-- Inline Validation Error -->
            <div v-if="validationError" class="export-error-banner" role="alert">
              <i class="bi bi-exclamation-circle-fill flex-shrink-0" aria-hidden="true"></i>
              <span>{{ validationError }}</span>
            </div>

            <!-- Optional Active Page Filters Toggle -->
            <div v-if="hasNonDateFilters" class="export-section export-filters-card">
              <label class="export-checkbox-row" for="audit-export-include-filters">
                <input
                  id="audit-export-include-filters"
                  v-model="form.includeFilters"
                  type="checkbox"
                  class="form-check-input export-checkbox"
                  :disabled="isExporting"
                />
                <div class="export-checkbox-copy">
                  <div class="export-checkbox-title">
                    {{ $t('auditLogs.exportIncludeFilters') }}
                  </div>
                  <div class="export-checkbox-desc">
                    {{ $t('auditLogs.exportIncludeFiltersHint') }}
                  </div>
                </div>
              </label>

              <div v-if="form.includeFilters" class="export-filter-chips">
                <span v-for="badge in filterBadges" :key="badge.key" class="export-filter-chip">
                  {{ badge.label }}
                </span>
              </div>
            </div>

            <!-- Row Cap Info Note -->
            <div class="export-info-note">
              <i class="bi bi-info-circle flex-shrink-0" aria-hidden="true"></i>
              <span>{{ $t('auditLogs.exportMaxRowsNote') }}</span>
            </div>
          </div>

          <div class="modal-actions">
            <button
              type="button"
              class="btn-modal-close"
              :disabled="isExporting"
              @click="handleClose"
            >
              {{ $t('common.cancel') }}
            </button>
            <button type="submit" class="btn-export-submit" :disabled="isExporting">
              <span
                v-if="isExporting"
                class="spinner-border spinner-border-sm"
                aria-hidden="true"
              ></span>
              <i v-else class="bi bi-download" aria-hidden="true"></i>
              <span>
                {{
                  isExporting
                    ? $t('auditLogs.exportDownloading')
                    : $t('auditLogs.exportConfirmBtn')
                }}
              </span>
            </button>
          </div>
        </form>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.export-modal-sheet {
  background: #ffffff;
  border-radius: 12px;
  width: 100%;
  max-width: 500px;
  max-height: 88vh;
  padding: 0;
  overflow: hidden;
  border: 1px solid #e2e8e4;
  box-shadow: 0 20px 44px rgba(15, 28, 20, 0.14);
  display: flex;
  flex-direction: column;
}

.export-modal-form {
  display: flex;
  flex-direction: column;
  min-height: 0;
  flex: 1;
}

.modal-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 0.75rem;
  padding: 1.15rem 1.4rem 0.9rem;
  border-bottom: 1px solid #edf2ef;
}

.modal-heading {
  margin: 0;
  font-size: 0.98rem;
  font-weight: 700;
  color: var(--roast-ink);
  display: flex;
  align-items: center;
}

.text-botanical {
  color: var(--botanical-primary);
}

.export-modal-subtitle {
  margin-top: 0.25rem;
  font-size: 0.79rem;
  color: var(--sage-muted);
  line-height: 1.45;
}

.btn-close-quiet {
  width: 28px;
  height: 28px;
  border-radius: 6px;
  border: none;
  background: transparent;
  color: #7a8a80;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 0.78rem;
  cursor: pointer;
  flex-shrink: 0;
}

.btn-close-quiet:hover:not(:disabled) {
  background: #f1f5f3;
  color: var(--roast-ink);
}

.modal-body-scroll {
  overflow-y: auto;
  padding: 1rem 1.4rem;
  display: flex;
  flex-direction: column;
  gap: 0.9rem;
}

.export-section__label {
  font-size: 0.78rem;
  font-weight: 700;
  color: var(--roast-ink);
  margin-bottom: 0.45rem;
}

.period-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 0.45rem;
}

.period-option {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
  min-height: 40px;
  padding: 0.45rem 0.75rem;
  border-radius: 9px;
  border: 1.5px solid #dce6e0;
  background: #ffffff;
  color: #3d5245;
  font-size: 0.8rem;
  font-weight: 600;
  cursor: pointer;
  text-align: left;
  transition: all 0.14s ease;
}

.period-option:hover:not(:disabled):not(.is-active) {
  background: #f4f8f5;
  border-color: #b8ccc0;
  color: var(--roast-ink);
}

.period-option.is-active {
  background: #eaf5ee;
  border-color: var(--botanical-primary);
  color: var(--botanical-deep);
  font-weight: 700;
}

.period-option:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

.period-option__label {
  min-width: 0;
  line-height: 1.3;
  overflow-wrap: break-word;
}

.period-option__icon {
  font-size: 0.82rem;
  flex-shrink: 0;
  color: #9cb0a4;
}

.period-option.is-active .period-option__icon {
  color: var(--botanical-primary);
}

.export-custom-box {
  padding: 0.78rem 0.85rem;
  border-radius: 10px;
  background: #f7faf8;
  border: 1px solid #e1ebe5;
}

.custom-date-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 0.65rem;
}

.custom-date-field {
  display: flex;
  flex-direction: column;
  gap: 0.3rem;
}

.custom-date-label {
  font-size: 0.75rem;
  font-weight: 600;
  color: #4f6356;
}

.custom-date-input {
  width: 100%;
}

.export-hint {
  margin-top: 0.5rem;
  font-size: 0.74rem;
  color: var(--sage-muted);
}

.export-error-banner {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  padding: 0.6rem 0.78rem;
  border-radius: 8px;
  background: #fef2f2;
  border: 1px solid #fecaca;
  color: #b91c1c;
  font-size: 0.79rem;
  font-weight: 600;
}

.export-filters-card {
  padding: 0.75rem 0.85rem;
  border-radius: 10px;
  border: 1px solid #e1ebe5;
  background: #ffffff;
}

.export-checkbox-row {
  display: flex;
  align-items: flex-start;
  gap: 0.6rem;
  cursor: pointer;
  margin: 0;
}

.export-checkbox {
  margin-top: 0.18rem;
  cursor: pointer;
  flex-shrink: 0;
}

.export-checkbox:checked {
  background-color: var(--botanical-primary);
  border-color: var(--botanical-primary);
}

.export-checkbox-title {
  font-size: 0.81rem;
  font-weight: 700;
  color: var(--roast-ink);
}

.export-checkbox-desc {
  font-size: 0.74rem;
  color: var(--sage-muted);
  margin-top: 0.1rem;
}

.export-filter-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 0.35rem;
  margin-top: 0.6rem;
  padding-top: 0.55rem;
  border-top: 1px solid #edf2ef;
}

.export-filter-chip {
  display: inline-flex;
  align-items: center;
  padding: 0.18rem 0.55rem;
  border-radius: 999px;
  background: #eef5f0;
  color: var(--botanical-deep);
  font-size: 0.73rem;
  font-weight: 600;
}

.export-info-note {
  display: flex;
  align-items: flex-start;
  gap: 0.45rem;
  font-size: 0.75rem;
  color: var(--sage-muted);
  line-height: 1.45;
}

.modal-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 0.55rem;
  padding: 0.85rem 1.4rem 1.15rem;
  border-top: 1px solid #edf2ef;
}

.btn-modal-close {
  height: 36px;
  padding: 0 1.05rem;
  border-radius: 8px;
  border: 1px solid #dce6e0;
  background: #ffffff;
  color: var(--roast-ink);
  font-size: 0.82rem;
  font-weight: 600;
  cursor: pointer;
}

.btn-modal-close:hover:not(:disabled) {
  background: #f5f8f6;
}

.btn-export-submit {
  height: 36px;
  padding: 0 1.1rem;
  border-radius: 8px;
  border: 1px solid var(--botanical-primary);
  background: var(--botanical-primary);
  color: #ffffff;
  font-size: 0.82rem;
  font-weight: 600;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 0.42rem;
  cursor: pointer;
  transition: all 0.14s ease;
}

.btn-export-submit:hover:not(:disabled) {
  background: var(--botanical-deep);
  border-color: var(--botanical-deep);
}

.btn-export-submit:disabled,
.btn-modal-close:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

@media (max-width: 575.98px) {
  .custom-date-grid {
    grid-template-columns: 1fr;
  }

  .modal-actions {
    flex-direction: row;
  }

  .modal-actions > button {
    flex: 1;
    min-height: 42px;
  }
}

@media (max-width: 379.98px) {
  .period-grid {
    grid-template-columns: 1fr;
  }
}
</style>
