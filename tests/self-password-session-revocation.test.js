import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  doesSelfUserUpdateRevokeSession,
  completeRevokedSessionLogout,
} from '../src/utils/sessionRevocation.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT_DIR = path.resolve(__dirname, '..')

const readText = (relPath) => fs.readFileSync(path.join(ROOT_DIR, relPath), 'utf8')
const readJson = (relPath) => JSON.parse(readText(relPath))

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

const sliceHandlerBody = (source, startMarker, endMarker) => {
  const startIdx = source.indexOf(startMarker)
  assert.ok(startIdx >= 0, `Could not locate "${startMarker}"`)
  const endIdx = source.indexOf(endMarker, startIdx + startMarker.length)
  assert.ok(endIdx > startIdx, `Could not locate "${endMarker}" after "${startMarker}"`)
  return source.slice(startIdx, endIdx)
}

test('doesSelfUserUpdateRevokeSession returns false when editing another user', () => {
  assert.equal(
    doesSelfUserUpdateRevokeSession({
      isSelf: false,
      payload: {
        name: 'Other Staff',
        email: 'staff@cafe.com',
        password: 'newpassword123',
        role: 'STAFF',
        is_active: false,
      },
      previousRole: 'OWNER',
    }),
    false,
  )
})

test('doesSelfUserUpdateRevokeSession returns false for self profile-only edits (name/email)', () => {
  assert.equal(
    doesSelfUserUpdateRevokeSession({
      isSelf: true,
      payload: {
        name: 'Updated Owner Name',
        email: 'owner2@cafe.com',
        role: 'OWNER',
        is_active: true,
      },
      previousRole: 'OWNER',
    }),
    false,
  )

  assert.equal(
    doesSelfUserUpdateRevokeSession({
      isSelf: true,
      payload: {
        name: 'Owner',
        password: '',
        role: 'OWNER',
        is_active: true,
      },
      previousRole: 'OWNER',
    }),
    false,
  )
})

test('doesSelfUserUpdateRevokeSession matches Backend rules for password, whitespace password, role, and deactivation', () => {
  assert.equal(
    doesSelfUserUpdateRevokeSession({
      isSelf: true,
      payload: {
        name: 'Owner',
        email: 'owner@cafe.com',
        password: 'newpassword123',
        role: 'OWNER',
        is_active: true,
      },
      previousRole: 'OWNER',
    }),
    true,
  )

  // Backend Joi does NOT trim passwords and user.service.js hashes any truthy string password
  assert.equal(
    doesSelfUserUpdateRevokeSession({
      isSelf: true,
      payload: {
        password: '      ',
      },
      previousRole: 'OWNER',
    }),
    true,
  )

  assert.equal(
    doesSelfUserUpdateRevokeSession({
      isSelf: true,
      payload: {
        is_active: false,
      },
      previousRole: 'OWNER',
    }),
    true,
  )

  assert.equal(
    doesSelfUserUpdateRevokeSession({
      isSelf: true,
      payload: {
        role: 'STAFF',
      },
      previousRole: 'OWNER',
    }),
    true,
  )
})

test('doesSelfUserUpdateRevokeSession rejects non-string password, non-boolean is_active, and blank/non-string roles', () => {
  assert.equal(doesSelfUserUpdateRevokeSession(), false)
  assert.equal(doesSelfUserUpdateRevokeSession({ isSelf: true, payload: null }), false)

  for (const badPassword of [123456, ['a'], {}, true, null]) {
    assert.equal(
      doesSelfUserUpdateRevokeSession({
        isSelf: true,
        payload: { password: badPassword },
        previousRole: 'OWNER',
      }),
      false,
    )
  }

  for (const nonBoolFalse of [0, '', 'false', null, undefined]) {
    assert.equal(
      doesSelfUserUpdateRevokeSession({
        isSelf: true,
        payload: { is_active: nonBoolFalse },
        previousRole: 'OWNER',
      }),
      false,
    )
  }

  for (const [role, previousRole] of [
    ['   ', 'OWNER'],
    ['OWNER', '   '],
    [123, 'OWNER'],
    ['OWNER', 123],
    ['OWNER', undefined],
  ]) {
    assert.equal(
      doesSelfUserUpdateRevokeSession({
        isSelf: true,
        payload: { role },
        previousRole,
      }),
      false,
    )
  }
})

test('completeRevokedSessionLogout clears auth BEFORE navigating to /login and never calls logout APIs', async () => {
  const calls = []
  let authenticatedDuringNavigation = null
  let isAuthenticated = true

  const authStore = {
    clearAuth() {
      isAuthenticated = false
      calls.push('clearAuth')
    },
    logout() {
      calls.push('UNEXPECTED_logout')
      throw new Error('Must not call authStore.logout() on already-revoked session')
    },
    logoutAll() {
      calls.push('UNEXPECTED_logoutAll')
      throw new Error('Must not call authStore.logoutAll() on already-revoked session')
    },
  }

  const appStore = {
    resetAppData() {
      calls.push('resetAppData')
    },
  }

  const toast = {
    success(msg, duration) {
      calls.push(`toast.success:${msg}:${duration}`)
    },
  }

  const router = {
    async replace(target) {
      authenticatedDuringNavigation = isAuthenticated
      calls.push(`router.replace:${target}`)
    },
  }

  await completeRevokedSessionLogout({
    authStore,
    appStore,
    router,
    toast,
    message: 'Password changed successfully. Please sign in again.',
  })

  assert.equal(authenticatedDuringNavigation, false)
  assert.deepEqual(calls, [
    'clearAuth',
    'resetAppData',
    'toast.success:Password changed successfully. Please sign in again.:4500',
    'router.replace:/login',
  ])
})

test('completeRevokedSessionLogout falls back to router.push, skips blank toasts, and absorbs navigation errors', async () => {
  const calls = []
  await completeRevokedSessionLogout({
    authStore: { clearAuth: () => calls.push('clearAuth') },
    appStore: { resetAppData: () => calls.push('resetAppData') },
    toast: { success: () => calls.push('toast.success') },
    router: {
      async push(target) {
        calls.push(`router.push:${target}`)
      },
    },
    message: '   ',
  })

  assert.deepEqual(calls, ['clearAuth', 'resetAppData', 'router.push:/login'])

  // Navigation rejection must never throw back into caller API error handler
  const errCalls = []
  await assert.doesNotReject(() =>
    completeRevokedSessionLogout({
      authStore: { clearAuth: () => errCalls.push('clearAuth') },
      appStore: { resetAppData: () => errCalls.push('resetAppData') },
      toast: { success: (msg) => errCalls.push(`toast:${msg}`) },
      router: {
        async replace() {
          throw new Error('Navigation aborted')
        },
      },
      message: 'Password changed successfully. Please sign in again.',
    }),
  )
  assert.deepEqual(errCalls, [
    'clearAuth',
    'resetAppData',
    'toast:Password changed successfully. Please sign in again.',
  ])

  // Tolerates empty options cleanly
  await assert.doesNotReject(() => completeRevokedSessionLogout())
})

test('ProfilePage.vue and SettingsPage.vue handleChangePassword invoke completeRevokedSessionLogout without logout APIs', () => {
  const profileSrc = readText('src/views/profile/ProfilePage.vue')
  const settingsSrc = readText('src/views/settings/SettingsPage.vue')

  const profileHandler = sliceHandlerBody(
    profileSrc,
    'const handleChangePassword = async () => {',
    'const openLogoutAllModal =',
  )
  assert.equal(profileHandler.includes('if (isChangingPassword.value) return'), true)
  assert.equal(profileHandler.includes('await completeRevokedSessionLogout('), true)
  assert.equal(profileHandler.includes("t('auth.passwordChangedRelogin')"), true)
  assert.equal(profileHandler.includes('authStore.logout('), false)
  assert.equal(profileHandler.includes('authStore.logoutAll('), false)

  const settingsHandler = sliceHandlerBody(
    settingsSrc,
    'const handleChangePassword = async () => {',
    'const handleLogoutAllDevices =',
  )
  assert.equal(settingsHandler.includes('if (isChangingPassword.value) return'), true)
  assert.equal(settingsHandler.includes('await completeRevokedSessionLogout('), true)
  assert.equal(settingsHandler.includes("t('auth.passwordChangedRelogin')"), true)
  assert.equal(settingsHandler.includes('authStore.logout('), false)
  assert.equal(settingsHandler.includes('authStore.logoutAll('), false)
  assert.equal(settingsSrc.includes('novalidate @submit.prevent="handleChangePassword"'), true)
})

test('UsersPage.vue handleSaveUser returns after completeRevokedSessionLogout BEFORE setUser and fetchUsers', () => {
  const usersSrc = readText('src/views/users/UsersPage.vue')

  assert.equal(usersSrc.includes('useRouter'), true)
  assert.equal(usersSrc.includes('useAppStore'), true)

  const saveHandler = sliceHandlerBody(
    usersSrc,
    'const handleSaveUser = async () => {',
    '// DELETE CONFIRMATION MODAL',
  )
  assert.equal(saveHandler.includes('if (isSaving.value) return'), true)
  assert.equal(saveHandler.includes('closeUserModal()'), false)
  assert.equal(saveHandler.includes('showUserModal.value = false'), true)
  assert.equal(saveHandler.includes('authStore.logout('), false)
  assert.equal(saveHandler.includes('authStore.logoutAll('), false)

  // Verify the self-revocation branch calls completeRevokedSessionLogout AND returns
  // strictly before both authStore.setUser(...) and await fetchUsers(...)
  const revokeHeaderMatch = /if\s*\(\s*doesSelfUserUpdateRevokeSession\([\s\S]*?\)\s*\)\s*\{/m.exec(
    saveHandler,
  )
  assert.ok(revokeHeaderMatch, 'handleSaveUser must guard self-revocation with an if-block')
  const openBraceIdx = revokeHeaderMatch.index + revokeHeaderMatch[0].length - 1
  let depth = 0
  let closeBraceIdx = -1
  for (let i = openBraceIdx; i < saveHandler.length; i++) {
    if (saveHandler[i] === '{') depth++
    else if (saveHandler[i] === '}') {
      depth--
      if (depth === 0) {
        closeBraceIdx = i
        break
      }
    }
  }
  assert.ok(closeBraceIdx > openBraceIdx, 'Could not find closing brace for self-revocation if-block')
  const revokeBranchBody = saveHandler.slice(openBraceIdx + 1, closeBraceIdx)
  assert.equal(revokeBranchBody.includes('await completeRevokedSessionLogout('), true)
  assert.equal(/\breturn\b/.test(revokeBranchBody), true)

  const revokeEndIdx = closeBraceIdx + 1
  const setUserIdx = saveHandler.indexOf('authStore.setUser(')
  const fetchUsersIdx = saveHandler.indexOf('await fetchUsers(pagination.value.page)')
  assert.ok(setUserIdx > revokeEndIdx, 'authStore.setUser must come after self-revocation early return')
  assert.ok(
    fetchUsersIdx > revokeEndIdx,
    'fetchUsers must come after self-revocation early return',
  )
})

test('en.json, km.json, and src/i18n/index.js stay synchronized for password re-login messages', () => {
  const en = readJson('src/locales/en.json')
  const km = readJson('src/locales/km.json')
  const i18nSrc = readText('src/i18n/index.js')

  assert.ok(en.auth.passwordChangedRelogin)
  assert.ok(km.auth.passwordChangedRelogin)
  assert.ok(en.profile.passwordReloginHint)
  assert.ok(km.profile.passwordReloginHint)
  assert.ok(en.users.selfPasswordReloginHint)
  assert.ok(km.users.selfPasswordReloginHint)

  for (const section of ['auth', 'profile', 'users']) {
    assert.deepEqual(
      collectLeafKeys(en[section]),
      collectLeafKeys(km[section]),
      `en.json and km.json "${section}" keys must stay 100% in sync`,
    )
  }

  assert.equal(
    i18nSrc.includes('password changed successfully. please sign in again.'),
    true,
  )
  assert.equal(
    i18nSrc.includes('session has been revoked. please log in again.'),
    true,
  )
  assert.equal(
    i18nSrc.includes('session is no longer valid. please log in again.'),
    true,
  )
})
