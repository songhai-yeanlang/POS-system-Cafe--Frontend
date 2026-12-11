/**
 * Framework-agnostic session-revocation helpers matching Backend token_version
 * and refresh_tokens invalidation rules (commit f539101: auth.service.js & user.service.js).
 */

export const doesSelfUserUpdateRevokeSession = ({
  isSelf = false,
  payload = {},
  previousRole,
} = {}) => {
  if (!isSelf || !payload || typeof payload !== 'object') {
    return false
  }

  const passwordChanged = typeof payload.password === 'string' && payload.password.length > 0
  const deactivated = payload.is_active === false
  const roleChanged =
    typeof payload.role === 'string' &&
    typeof previousRole === 'string' &&
    payload.role.trim() !== '' &&
    previousRole.trim() !== '' &&
    payload.role !== previousRole

  return passwordChanged || deactivated || roleChanged
}

export const completeRevokedSessionLogout = async ({
  authStore,
  appStore,
  router,
  toast,
  message = '',
  duration = 4500,
} = {}) => {
  // Clear auth FIRST so router guestOnly guards allow /login and no further
  // authenticated requests can fire with the revoked JWT or refreshToken.
  // Never call authStore.logout() / logoutAll() here because Backend already
  // revoked all sessions atomically during the password/account update.
  authStore?.clearAuth?.()
  appStore?.resetAppData?.()

  const cleanMessage = typeof message === 'string' ? message.trim() : ''
  if (cleanMessage) {
    toast?.success?.(cleanMessage, duration)
  }

  try {
    if (typeof router?.replace === 'function') {
      await router.replace('/login')
    } else if (typeof router?.push === 'function') {
      await router.push('/login')
    }
  } catch {
    // Auth is already cleared and Backend revoked the session; never trigger
    // a misleading "Failed to change password" toast on router navigation errors.
  }
}
