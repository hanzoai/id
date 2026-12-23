import { useEffect, useId, useMemo, useState } from 'react'
import encodeQR from '@paulmillr/qr'
import type { AuthClient } from '../client'
import type { MfaIdentity, MfaSetup } from '../types'
import { Alert } from './Alert'
import { OTPForm } from './OTPForm'

export interface MfaEnrollFormProps {
  readonly client: AuthClient
  /**
   * Called once the factor is on AND the person has acknowledged their recovery
   * codes. The caller continues the session (onboarding or the OIDC code
   * redirect).
   */
  readonly onComplete: () => void
}

/**
 * Forced TOTP enrollment, shown when IAM answers a login with `RequiredMfa` (org
 * policy requires a factor and the user has none). There is intentionally NO skip
 * control — the only way past this screen is to enroll. The QR is rendered locally
 * from the `otpauth://` URI, so the TOTP secret never leaves the browser.
 *
 * Flow: `getAccount` (resolve identity from the session IAM set with
 * `RequiredMfa`) → `mfaInitiate` (secret + QR) → the person scans → `mfaEnable`
 * with the passcode, which is what PROVES the authenticator works and is the only
 * call that writes → show the recovery codes IAM minted → `onComplete`.
 *
 * The recovery codes come back from `mfaEnable`, once, and are shown on their own
 * step with an acknowledgement. They used to be displayed alongside the QR before
 * anything was enrolled, which showed codes for enrolments that were abandoned and
 * — worse — asked the client to echo them back as the values to store.
 */
export function MfaEnrollForm({ client, onComplete }: MfaEnrollFormProps) {
  const [identity, setIdentity] = useState<MfaIdentity | null>(null)
  const [setup, setSetup] = useState<MfaSetup | null>(null)
  const [recoveryCodes, setRecoveryCodes] = useState<readonly string[] | null>(null)
  const [fatal, setFatal] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const errorId = useId()

  useEffect(() => {
    let cancelled = false
    async function begin() {
      try {
        const id = await client.getAccount()
        if (!id) throw new Error('Your session could not be resolved. Please sign in again.')
        const s = await client.mfaInitiate(id)
        if (cancelled) return
        setIdentity(id)
        setSetup(s)
      } catch (e) {
        if (!cancelled) setFatal(e instanceof Error ? e.message : String(e))
      }
    }
    void begin()
    return () => {
      cancelled = true
    }
  }, [client])

  const qrSvg = useMemo(() => (setup ? encodeQR(setup.url, 'svg') : ''), [setup])

  async function onCode(code: string) {
    if (!identity || !setup || busy) return
    setBusy(true)
    setError(null)
    try {
      // One call: IAM verifies the passcode against the secret it is being asked to
      // store, and writes only if it matches. A wrong code changes nothing.
      const enrolled = await client.mfaEnable({
        owner: identity.owner,
        name: identity.name,
        mfaType: setup.mfaType,
        secret: setup.secret,
        passcode: code,
      })
      if (!enrolled.ok) {
        setError(enrolled.error ?? 'That code did not match. Try the current code from your app.')
        return
      }
      // The codes exist in exactly one place now — this response. If there are none,
      // the account already had them from an earlier factor.
      if (enrolled.recoveryCodes.length > 0) {
        setRecoveryCodes(enrolled.recoveryCodes)
        return
      }
      onComplete()
    } finally {
      setBusy(false)
    }
  }

  if (fatal) {
    return (
      <div className="id-mfa-enroll">
        <h2>Two-factor setup</h2>
        <Alert id={errorId} message={fatal} />
      </div>
    )
  }

  if (recoveryCodes) {
    return (
      <div className="id-mfa-enroll">
        <h2>Save your recovery codes</h2>
        <p className="lede">
          Two-factor authentication is on. These codes are the way back into your account if you
          lose your device. Each one works once, and this is the only time they are shown.
        </p>
        <ul className="id-mfa-recovery">
          {recoveryCodes.map((code) => (
            <li key={code}><code>{code}</code></li>
          ))}
        </ul>
        <button type="button" onClick={onComplete}>I have saved these codes</button>
      </div>
    )
  }

  if (!setup) {
    return (
      <div className="id-mfa-enroll">
        <h2>Two-factor setup</h2>
        <div className="id-loading-state" role="status" aria-label="Preparing your authenticator">
          <div className="id-spinner" aria-hidden="true" />
          <p className="lede">Preparing your authenticator</p>
        </div>
      </div>
    )
  }

  return (
    <div className="id-mfa-enroll">
      <h2>Set up two-factor authentication</h2>
      <p className="lede">
        Your organization requires two-factor authentication. Scan this QR code with an
        authenticator app (Google Authenticator, 1Password, Authy), then enter the 6-digit code it
        shows.
      </p>
      <div
        className="id-mfa-qr"
        role="img"
        aria-label="TOTP enrollment QR code"
        // Local SVG from @paulmillr/qr — the otpauth secret never leaves the browser.
        dangerouslySetInnerHTML={{ __html: qrSvg }}
      />
      <details className="id-mfa-manual">
        <summary>Can't scan? Enter this key manually</summary>
        <code className="id-mfa-secret">{setup.secret}</code>
      </details>
      <Alert id={errorId} message={error} />
      <OTPForm channel="totp" onSubmit={onCode} />
    </div>
  )
}
