import { useId, useState } from 'react'
import type { FormEvent } from 'react'
import type { AuthClient } from '../client'
import type { LoginResponse } from '../types'
import { Alert } from './Alert'
import { Submit } from './Submit'

export interface WalletEmailStepProps {
  readonly client: AuthClient
  /** The application the code is minted under (`owner/name`), read from its descriptor. */
  readonly application: () => Promise<string | undefined>
  /** Why IAM sent the person here ({@link LoginResponse.walletEmail}). */
  readonly reason: NonNullable<LoginResponse['walletEmail']>
  /**
   * Sign the wallet again with the address and the code, and answer IAM's refusal
   * in words, or null when the sign-in went through. The proof is spent by the first
   * attempt, so this is a second signature in the person's wallet.
   */
  readonly onConfirm: (email: string, code: string) => Promise<string | null>
  readonly onCancel: () => void
}

/**
 * The address every account holds, asked of a wallet.
 *
 * A wallet is a way to sign in, not a way to be reached, and an account nobody can
 * reach is one nobody can tell from a script. So the person gives an address, IAM
 * mails it a six-digit code, and the wallet signs once more carrying both. IAM does
 * the proving; this only collects and forwards. The wallet stays the sign-in — there
 * is no password and nothing to remember.
 */
export function WalletEmailStep({ client, application, reason, onConfirm, onCancel }: WalletEmailStepProps) {
  const [email, setEmail] = useState('')
  const [code, setCode] = useState('')
  // The address a code went to. The stage IS this state: null asks for the address,
  // an address asks for the code that proves it.
  const [sentTo, setSentTo] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(
    reason === 'invalid' ? 'That address cannot be used. Use your own email, not a temporary one.' : null,
  )
  const errorId = useId()

  async function send(e: FormEvent) {
    e.preventDefault()
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      const app = await application()
      if (!app) {
        setError('This sign-in could not be read. Try again in a moment.')
        return
      }
      const sent = await client.sendCode({ dest: email.trim(), channel: 'email', application: app })
      if (!sent.ok) {
        setError(sent.error ?? 'The code could not be sent.')
        return
      }
      setCode('')
      setSentTo(email.trim())
    } finally {
      setBusy(false)
    }
  }

  async function confirm(e: FormEvent) {
    e.preventDefault()
    if (busy || sentTo === null) return
    setBusy(true)
    setError(null)
    try {
      const refused = await onConfirm(sentTo, code)
      if (refused) setError(refused)
    } finally {
      setBusy(false)
    }
  }

  if (sentTo !== null) {
    return (
      <form onSubmit={confirm} className="id-form" aria-busy={busy} data-wallet-email="code">
        <p className="id-info">We sent a 6-digit code to {sentTo}. Your wallet will ask you to sign once more.</p>
        <label className="id-field">
          <span>Code</span>
          <input
            className="id-input"
            type="text"
            inputMode="numeric"
            pattern="\d{6}"
            maxLength={6}
            autoComplete="one-time-code"
            aria-invalid={error !== null || undefined}
            aria-describedby={errorId}
            value={code}
            onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
            required
          />
        </label>
        <Alert id={errorId} message={error} />
        <Submit busy={busy} ready={code.length === 6} label="Confirm and continue" busyLabel="Signing in…" />
        <button
          type="button"
          className="id-linkbtn"
          onClick={() => {
            setSentTo(null)
            setError(null)
          }}
        >
          Use a different email
        </button>
      </form>
    )
  }

  return (
    <form onSubmit={send} className="id-form" aria-busy={busy} data-wallet-email="address">
      <p className="id-info">
        {reason === 'code'
          ? 'That code did not work. Ask for a new one.'
          : 'Add your email to continue. Every account has one, and your wallet stays how you sign in.'}
      </p>
      <label className="id-field">
        <span>Email</span>
        <input
          className="id-input"
          type="email"
          autoComplete="email"
          aria-invalid={error !== null || undefined}
          aria-describedby={errorId}
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          required
        />
      </label>
      <Alert id={errorId} message={error} />
      <Submit busy={busy} ready={email.includes('@')} label="Send code" busyLabel="Sending…" />
      <button type="button" className="id-linkbtn" onClick={onCancel}>
        Cancel
      </button>
    </form>
  )
}
