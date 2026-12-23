import { useEffect, useId, useState } from 'react'
import type { Brand } from '@hanzo/id-shared'
import {
  Alert,
  EmailConfirmForm,
  LoginForm,
  MfaEnrollForm,
  OTPForm,
  SocialButtons,
  mfaChannelOf,
  authorizeRequest,
  type AuthClient,
  type BrowserAccount,
  type LoginResponse, attachParkedWallet } from '@hanzo/id-auth'
import { BrandFooter } from '../components/BrandFooter'
import { clientIdFrom, hintFrom, returnFrom, RETURN_KEY, signupHref } from '../route'

export function Login({ client, brand }: { client: AuthClient; brand: Brand }) {
  const sp = new URLSearchParams(window.location.search)
  const redirectUri = sp.get('redirect_uri') ?? undefined
  const state = sp.get('state') ?? undefined
  const clientIdOverride = clientIdFrom(window.location.search, window.location.pathname)
  const codeChallenge = sp.get('code_challenge') ?? undefined
  const codeChallengeMethod = (sp.get('code_challenge_method') as 'S256' | 'plain' | null) ?? undefined
  const nonce = sp.get('nonce') ?? undefined
  // A provider the user already chose upstream (the console sends
  // `?provider_hint=provider-github` when they click "Continue with GitHub"
  // over there). With no live session we launch that provider straight away
  // instead of showing this form — so the click lands directly in the social
  // flow, never bouncing the user to a second login page. We honor ONLY
  // `provider_hint`, never a bare `provider=` (the SSO SDK uses that for its
  // `<org>-iam` IDP hint — a different meaning).
  const providerHint = sp.get('provider_hint') ?? undefined

  // Reaching this page ALREADY MEANS there is no session to sign in with.
  //
  // Single sign-on is the issuer's, and it happens one hop upstream:
  // `/v1/iam/oauth/authorize` calls `silentGrant` (iam internal/oidc/authorize.go)
  // and, when a live `iam_session_id` answers the request, 302s straight to the
  // app's redirect_uri with a code. It only falls through to this page when that
  // refused — no session, a session too old for `max_age`, an id_token_hint
  // naming somebody else — or when the client asked for a screen outright with
  // `prompt=login` / `prompt=select_account`. Measured against production: with
  // a live session, authorize redirects to the callback with a code and this
  // page never loads at all.
  //
  // So a silent mint attempted HERE could only ever re-ask a question the server
  // had just answered no to, one hop earlier. It POSTed /v1/iam/login on mount
  // with nothing but `{type:'code', application}`, and IAM refused it —
  // `login_required` — for every signed-out visitor. That 400 sat in the console
  // of every sign-in, permanently, wearing the same shape as a real credential
  // failure.
  //
  // Worse, on the paths where authorize deliberately skips its silent branch,
  // the client mint SUCCEEDED and overrode the decision: `prompt=login` and
  // `max_age=0` both minted a code from the ambient session and bounced through
  // with no screen shown — the re-authentication a relying party asks for before
  // a sensitive operation, silently not performed.
  //
  // The page therefore renders what it is for: a credential form.
  //
  // A caller that sent the user here to REGISTER should get registration.
  // hanzo.app's "Get started" forwards `signup=true`; `screen_hint=signup` is
  // the OIDC-standard spelling of the same request, so both are honored.
  const wantsSignup = sp.get('signup') === 'true' || sp.get('screen_hint') === 'signup'
  // prompt=select_account asks the person which account to use. IAM forwards it
  // here only after declining to answer from a session, and forwards login_hint
  // with it: the account an application named, which starts the form filled in.
  const choosing = Boolean(redirectUri) && (sp.get('prompt') ?? '').split(' ').includes('select_account')
  const loginHint = hintFrom(window.location.search)
  // An invite link sends a person here to sign in and then come back to press
  // Join. Only a bare sign-in returns: an app waiting on a code gets its code.
  const back = redirectUri ? undefined : returnFrom(window.location.search, window.location.origin)
  // An application's request leaves the key alone: it is this site's own return
  // (the account page's "Add another account"), which /callback reads when that
  // request comes back here, and only a bare sign-in has a return of its own.
  useEffect(() => {
    try {
      if (back) sessionStorage.setItem(RETURN_KEY, back)
      else if (!redirectUri) sessionStorage.removeItem(RETURN_KEY)
    } catch {
      // No session storage: a provider sign-in lands on onboarding as before.
    }
  }, [back, redirectUri])
  const [phase, setPhase] = useState<'federate' | 'choose' | 'form' | 'register'>(
    providerHint ? 'federate' : wantsSignup ? 'register' : choosing ? 'choose' : 'form',
  )
  // The people signed in on this browser; null until IAM has answered.
  const [accounts, setAccounts] = useState<BrowserAccount[] | null>(null)

  // null = show the credential form; otherwise IAM held the sign-in — an address
  // to confirm or a second factor — and we render the matching step instead of
  // navigating on.
  const [held, setHeld] = useState<LoginResponse | null>(null)
  // IAM's sentence for a held sign-in that lapsed before its step was finished;
  // shown on the credential form the person is returned to.
  const [expired, setExpired] = useState<string | null>(null)
  // Which identifier the credential form asks for. It lives HERE because two
  // siblings act on it — the form renders the field, the strip's phone entry
  // switches it — and a value two components share belongs to their parent.
  const [kind, setKind] = useState<'email' | 'phone'>('email')
  // The last refusal. IAM says the same sentence for a wrong password and for
  // an address with no account, so the page says where each case goes.
  const [refused, setRefused] = useState<string | null>(null)
  const [challengeError, setChallengeError] = useState<string | null>(null)
  const challengeErrorId = useId()

  const clientId = clientIdOverride ?? client.org.clientId

  // Whether this application takes new accounts. "Create a new account" is drawn only
  // when IAM says yes; an unreadable answer draws nothing. The server stays the
  // only gate.
  const [signupOpen, setSignupOpen] = useState(false)
  useEffect(() => {
    let live = true
    void client
      .getAppLogin(clientIdOverride, redirectUri)
      .then((app) => {
        if (live) setSignupOpen(app?.enableSignUp === true)
      })
      .catch(() => {})
    return () => {
      live = false
    }
  }, [client, clientIdOverride, redirectUri])

  // Nobody signed in here means there is nobody to choose: the form it is.
  useEffect(() => {
    if (phase !== 'choose') return
    let live = true
    void client
      .accounts()
      .catch(() => [])
      .then((list) => {
        if (!live) return
        if (list.length > 0) setAccounts(list)
        else setPhase('form')
      })
    return () => {
      live = false
    }
  }, [phase, client])

  // Choosing re-enters authorize naming that person by subject, which no two
  // accounts share (an address can belong to one person in two orgs), and IAM
  // answers from their session. The request is the one this page was handed, so
  // the code IAM mints is bound to the same client, redirect, state, nonce and
  // PKCE challenge.
  function choose(account: BrowserAccount) {
    const req = authorizeRequest(window.location.search, clientId)
    if (req) window.location.replace(client.authorize({ ...req, loginHint: account.sub }))
  }

  // The credential check succeeded (or MFA was satisfied). For a downstream
  // OIDC request, re-enter authorize with the now-established IAM session so it
  // mints the code; for a bare portal sign-in, land on onboarding to prompt the plan.
  async function completeAfterAuth() {
    // A wallet refused earlier for having no account attaches to the account
    // that just satisfied its factor.
    await attachParkedWallet(client)
    if (redirectUri) {
      // Named, because the sign-in just made is current at IAM but may not be the
      // only one here: with several signed in and none named, authorize asks the
      // person to choose — a question they answered by signing in.
      const [current] = await client.accounts()
      window.location.href = client.authorize({
        clientId,
        redirectUri,
        state: state ?? '',
        codeChallenge,
        codeChallengeMethod,
        loginHint: current?.sub,
      })
    } else {
      window.location.href = back ?? '/onboarding'
    }
  }

  // Where a held sign-in goes once its step is done, whichever step it was. IAM
  // answers what the sign-in itself would have: another hold (a second factor
  // can follow a confirmed address), the app's redirect with its code, or a bare
  // session, which lands where the credential form would have landed it.
  async function answered(res: LoginResponse) {
    if (res.emailRequired || res.mfaRequired) {
      setHeld(res)
      return
    }
    if (res.redirectUrl && !back) {
      await attachParkedWallet(client)
      window.location.href = res.redirectUrl
      return
    }
    await completeAfterAuth()
  }

  // Registration lives on its own page, so this is a real navigation rather than
  // a branch in the render. `replace`, not `assign`: Back from the signup form
  // must return to whatever sent the user here, not to a login page that would
  // immediately bounce forward again. The whole request travels (`signupHref`).
  useEffect(() => {
    if (phase === 'register') {
      window.location.replace(signupHref(window.location.pathname, window.location.search))
    }
  }, [phase])

  if (phase === 'register') {
    return (
      <div className="id-page id-login">
        <main aria-busy="true">
          <div className="id-loading-state" role="status" aria-label="Signing you in">
            <div className="id-spinner" aria-hidden="true" />
            <p>Signing you in</p>
          </div>
        </main>
        <BrandFooter brand={brand} org={client.org} />
      </div>
    )
  }

  // Auto-launch the hinted provider. `SocialButtons` is headless here — it
  // resolves the app config and runs the hop; we show a busy state meanwhile,
  // and drop to the form only if the hint matched no configured provider.
  if (phase === 'federate') {
    return (
      <div className="id-page id-login">
        <main aria-busy="true">
          <div className="id-loading-state" role="status" aria-label="Signing you in">
            <div className="id-spinner" aria-hidden="true" />
            <p>Signing you in</p>
          </div>
          <SocialButtons
            client={client}
            clientIdOverride={clientIdOverride}
            intent="signin"
            postLoginRedirect={redirectUri}
            autoStart={providerHint}
            onAutoStartResolved={(started) => {
              if (!started) setPhase('form')
            }}
          />
        </main>
        <BrandFooter brand={brand} org={client.org} />
      </div>
    )
  }

  if (phase === 'choose') {
    return (
      <div className="id-page id-login">
        <main aria-busy={accounts === null || undefined}>
          <h1>Choose an account</h1>
          {accounts === null ? (
            <div className="id-loading-state" role="status" aria-label="Finding your accounts">
              <div className="id-spinner" aria-hidden="true" />
              <p>Finding your accounts</p>
            </div>
          ) : (
            <div className="id-social">
              {accounts.map((a) => (
                <button key={a.sub} type="button" className="id-btn ghost row id-account" onClick={() => choose(a)}>
                  {a.avatar ? (
                    <img className="id-avatar" src={a.avatar} alt="" />
                  ) : (
                    <span className="id-avatar" aria-hidden="true">
                      {(a.displayName || a.name).slice(0, 1).toUpperCase()}
                    </span>
                  )}
                  <span className="id-account-who">
                    <span>{a.displayName || a.name}</span>
                    {a.email ? <span className="id-account-email">{a.email}</span> : null}
                  </span>
                </button>
              ))}
              <button type="button" className="id-btn ghost" onClick={() => setPhase('form')}>
                Use another account
              </button>
            </div>
          )}
        </main>
        <BrandFooter brand={brand} org={client.org} />
      </div>
    )
  }

  if (held?.emailRequired) {
    return (
      <div className="id-page id-login">
        <main>
          <EmailConfirmForm
            client={client}
            challenge={held.emailRequired}
            onAnswer={answered}
            onExpired={(message) => {
              setHeld(null)
              setExpired(message)
            }}
          />
        </main>
        <BrandFooter brand={brand} org={client.org} />
      </div>
    )
  }

  if (held?.mfaStage === 'enroll') {
    return (
      <div className="id-page id-login">
        <main>
          <MfaEnrollForm client={client} onComplete={completeAfterAuth} />
        </main>
        <BrandFooter brand={brand} org={client.org} />
      </div>
    )
  }

  if (held?.mfaStage === 'challenge') {
    const iamType = held.mfaTypes?.[0] ?? 'app'
    async function onChallenge(code: string) {
      setChallengeError(null)
      const res = await client.mfaChallenge({
        mfaType: iamType,
        passcode: code,
        clientId,
        application: client.org.appName,
        organization: client.org.orgId,
        redirectUri,
        state,
        codeChallenge,
        codeChallengeMethod,
      })
      if (res.error) {
        setChallengeError(res.error)
      } else {
        await answered(res)
      }
    }
    return (
      <div className="id-page id-login">
        <main>
          <h1>Two-factor authentication</h1>
          <p className="lede">Enter the code from your authenticator app to finish signing in.</p>
          <Alert id={challengeErrorId} message={challengeError} />
          <OTPForm channel={mfaChannelOf(iamType)} brand={brand} org={client.org} onSubmit={onChallenge} />
        </main>
        <BrandFooter brand={brand} org={client.org} />
      </div>
    )
  }

  return (
    <div className="id-page id-login">
      <main>
        {/* The form SIGNS IN, and the heading says so. IAM answers one sentence
            whether the password is wrong or the account does not exist, so the
            page cannot promise to tell a person which they are. A first-time
            identity arrives through a provider under the rule, which IAM
            provisions wherever the application allows sign-up.
            No brand in the heading: the mark top-left says whose sign-in this is. */}
        <h1>Sign in</h1>
        {expired ? (
          <p className="id-note" role="status">
            {expired}
          </p>
        ) : null}
        {/* THE CREDENTIAL LEADS: email or username, password, Continue, the code
            switch. Then "or", then Google, GitHub, the wallet and the phone —
            each drawn only when this application can complete it. The form is a
            child so PROVIDER_ORDER places it and the rule with everything else;
            that list is the one arrangement for every brand. */}
        <SocialButtons
          client={client}
          clientIdOverride={clientIdOverride}
          intent="signin"
          postLoginRedirect={redirectUri}
          kind={kind}
          onKind={setKind}
          onEmailRequired={setHeld}
        >
          <LoginForm
            client={client}
            redirectUri={redirectUri}
            state={state}
            clientIdOverride={clientIdOverride ?? undefined}
            codeChallenge={codeChallenge}
            codeChallengeMethod={codeChallengeMethod}
            nonce={nonce}
            onMfaRequired={setHeld}
            onEmailRequired={setHeld}
            onRefused={setRefused}
            kind={kind}
            onKind={setKind}
            identifier={loginHint}
            onAuthenticated={
              back
                ? () => {
                    window.location.href = back
                  }
                : undefined
            }
          />
          {refused ? (
            <p className="id-note" role="status">
              That didn&apos;t match. Forgot your password?{' '}
              <a href={`/forget${window.location.search}`}>Reset it</a>.
            </p>
          ) : null}
        </SocialButtons>
        <p className="id-footer-links">
          <a href={`/forget${window.location.search}`}>Forgot password?</a>
        </p>
        {/* The way in for somebody with no account, as the last line of the
            column, in the style of the signup page's "Already have an account?".
            It opens registration for the same application with the same
            request, so the new account returns to the app that sent it. */}
        {signupOpen ? (
          <p className="id-footer-links">
            No account?{' '}
            <a href={signupHref(window.location.pathname, window.location.search)}>Create a new account</a>
          </p>
        ) : null}
      </main>
      <BrandFooter brand={brand} org={client.org} />
    </div>
  )
}
