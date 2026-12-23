/**
 * Multi-chain wallet Sign-In-With-X — the ONE client-side orchestration.
 *
 * Decomplected: connect+sign is the BROWSER's job (native `@hanzo/id-connect`
 * connectors — viem / @solana injected wallets, no WalletConnect, no projectId),
 * verify is the SERVER's job (IAM `POST /v1/iam/web3/verify`, which runs the same
 * `walletconnect.VerifyProof` the connectors target). This module ties the two
 * into a single call so the UI only picks a chain and follows the redirect.
 *
 *   client: nonce ─► connect ─► signLogin(challenge) ─► SignedProof
 *           ─► POST verify ─► IAM signs in ─► same redirect the password flow uses
 *
 * Wire contract (verified against `hanzoai/iam` controllers/web3_auth.go):
 *   GET  {iamUrl}/v1/iam/web3/nonce?chain=<c>&address=<a>
 *        → {status:'ok', data:{domain,uri,statement,nonce,issuedAt,
 *                              expirationTime,version}}   (a LoginChallenge)
 *   POST {iamUrl}/v1/iam/web3/verify   body = SignedProof + routing fields
 *        → same success shape as /v1/iam/login (auth code | session cookie).
 */
import type { Org } from '@hanzo/id-shared'
import type { Chain, LoginChallenge, SignedProof } from '@hanzo/id-connect'
import { CHAINS } from '@hanzo/id-connect'
import type { AuthClient } from './client'
import type { LoginParams, LoginResponse } from './types'

/**
 * Connect a wallet on `chain` and sign `challenge`, returning the proof. The
 * single seam between this orchestrator and the browser wallet libs: the default
 * lazy-loads `@hanzo/id-connect/login` (so importing this module never pulls
 * viem/sats-connect, and the wallet bundle is code-split until first use); tests
 * inject a fake. One signature, one way.
 */
export type WalletSigner = (chain: Chain, challenge: LoginChallenge) => Promise<SignedProof>

const defaultSigner: WalletSigner = async (chain, challenge) => {
  const { loginWithWallet } = await import('@hanzo/id-connect/login')
  const { proof } = await loginWithWallet({ chain, challenge })
  return proof
}

/**
 * The chains a wallet may sign in with HERE: the families this IAM will verify a
 * signature for, narrowed to the ones this browser bundle can produce one with.
 *
 * Two different facts, and neither belongs to the other side. IAM publishes what
 * it accepts on `GET /v1/iam/auth/methods` as `web3Chains`, read from the same
 * list its nonce and verify endpoints gate on (`schema.WalletChains`), so a screen
 * cannot offer a chain the verifier refuses. `@hanzo/id-connect` publishes CHAINS,
 * the families it has a connector for, so a screen cannot offer a chain this
 * browser cannot sign. The offer is the intersection.
 *
 * This replaces a hardcoded two-chain list. That list was a COPY of a server
 * policy ("TON / XRP / Bitcoin verifiers are still stubs") kept in the browser,
 * where it could only ever drift: IAM answers a real CAIP-122 challenge on seven
 * families today, five of which this bundle can sign, and the copy offered two.
 *
 * Fails closed to no chains — the same rule the social strip follows, since a
 * button that cannot finish is worse than an absent one.
 */
export async function offeredWalletChains(
  org: Org,
  clientId: string,
  fetchImpl: typeof fetch = fetch,
): Promise<Chain[]> {
  const url = new URL('/v1/iam/auth/methods', org.iamUrl)
  url.searchParams.set('clientId', clientId)
  const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null
  let timer: ReturnType<typeof setTimeout> | null = null
  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      ctrl?.abort()
      reject(new Error('Request timed out'))
    }, 6_000)
  })
  try {
    const res = await Promise.race([
      fetchImpl(url.toString(), {
        headers: { Accept: 'application/json' },
        ...(ctrl ? { signal: ctrl.signal } : {}),
      }),
      timeoutPromise,
    ])
    const body = (await res.json()) as Record<string, unknown>
    const data = (typeof body.data === 'object' && body.data ? body.data : {}) as Record<string, unknown>
    if (body.status !== 'ok' || !Array.isArray(data.web3Chains)) return []
    return CHAINS.filter((c) => (data.web3Chains as unknown[]).includes(c))
  } catch {
    return []
  } finally {
    if (timer) clearTimeout(timer)
  }
}

/** Display label per chain, shown on each connect button. */
export const WALLET_CHAIN_LABELS: Record<Chain, string> = {
  evm: 'Ethereum / EVM',
  solana: 'Solana',
  bitcoin: 'Bitcoin',
  ton: 'TON',
  xrp: 'XRP',
}

/** The `window` fields the injected-wallet sniff reads — kept local so the
 * wallet libs stay out of this module (detection is a pure property read). */
export interface WalletWindow {
  readonly ethereum?: unknown
  readonly phantom?: { readonly ethereum?: unknown; readonly solana?: unknown }
  readonly solana?: unknown
  readonly solflare?: unknown
  readonly backpack?: unknown
}

export interface WalletDeepLink {
  readonly id: 'metamask' | 'phantom' | 'coinbase'
  readonly name: string
  readonly href: string
}

const MOBILE_UA_RE = /Android|iPhone|iPad|iPod|IEMobile|Opera Mini|Mobile/i

/** Detect iOS Safari, iPadOS desktop-mode Safari, and Android Chrome / mobile browsers. */
export function isMobileWalletBrowser(
  userAgent: string | undefined = typeof navigator !== 'undefined' ? navigator.userAgent : undefined,
  maxTouchPoints: number | undefined = typeof navigator !== 'undefined' ? navigator.maxTouchPoints : undefined,
): boolean {
  if (!userAgent) return false
  if (MOBILE_UA_RE.test(userAgent)) return true
  return /Macintosh/i.test(userAgent) && (maxTouchPoints ?? 0) > 1
}

/** Build mobile deep-link handoff URLs preserving the full login + OIDC query URL. */
export function buildWalletDeepLinks(currentHref: string): WalletDeepLink[] {
  let url: URL
  try {
    url = new URL(currentHref)
  } catch {
    return []
  }
  const hint = (url.searchParams.get('provider_hint') ?? url.searchParams.get('provider') ?? '')
    .trim()
    .toLowerCase()
  if (hint !== 'wallet' && hint !== 'web3' && hint !== 'provider-web3' && hint !== 'provider-wallet') {
    url.searchParams.set('provider_hint', 'wallet')
  }
  const target = url.href
  const withoutScheme = target.replace(/^https?:\/\//i, '')
  const encodedTarget = encodeURIComponent(target)
  const encodedOrigin = encodeURIComponent(url.origin)

  return [
    {
      id: 'metamask',
      name: 'MetaMask',
      href: `https://metamask.app.link/dapp/${withoutScheme}`,
    },
    {
      id: 'phantom',
      name: 'Phantom',
      href: `https://phantom.app/ul/browse/${encodedTarget}?ref=${encodedOrigin}`,
    },
    {
      id: 'coinbase',
      name: 'Coinbase Wallet',
      href: `https://go.cb-w.com/dapp?cb_url=${encodedTarget}`,
    },
  ]
}

export function isNoInjectedWalletError(error: string | undefined): boolean {
  return Boolean(error && /no injected .* wallet found/i.test(error))
}

/** Is an injected wallet for `chain` present on `w`? Mirrors the connectors'
 * own discovery: EVM = `window.ethereum` / `window.phantom.ethereum`,
 * Solana = Phantom/Solflare/Backpack injected providers. */
function chainInjected(chain: Chain, w: WalletWindow): boolean {
  switch (chain) {
    case 'evm':
      return Boolean(w.ethereum || w.phantom?.ethereum)
    case 'solana':
      return Boolean(w.solana || w.phantom?.solana || w.solflare || w.backpack)
    default:
      // No sniff for this family, so it is never auto-detected — it stays
      // reachable from the chooser, which is the honest answer for a wallet whose
      // presence a page cannot read.
      return false
  }
}

/**
 * Which of the `offered` chains have an injected provider right now. A pure
 * `window` sniff — no connect, no I/O — that powers the chain-agnostic "Connect
 * Wallet" entry: exactly one match → connect straight; zero or many → let the user
 * pick. The offer comes from the caller ({@link offeredWalletChains}), so what can
 * be detected is always a subset of what can complete.
 */
export function detectWalletChains(
  offered: readonly Chain[],
  w: WalletWindow | undefined = typeof window === 'undefined' ? undefined : (window as WalletWindow),
): Chain[] {
  if (!w) return []
  return offered.filter((c) => chainInjected(c, w))
}

/** Routing context for the verify POST — exactly what the password flow carries. */
export interface WalletLoginContext {
  /** Override the OAuth client_id (downstream app); defaults to org.clientId. */
  readonly clientId?: string
  /** Downstream app `redirect_uri`; presence flips the flow to the auth-code (SSO) path. */
  readonly redirectUri?: string
  readonly state?: string
  /** OIDC nonce from the downstream authorize request, echoed into the minted code. */
  readonly nonce?: string
  readonly codeChallenge?: string
  readonly codeChallengeMethod?: 'S256' | 'plain'
  /**
   * IAM verify method: `'signup'` (default unified Sign-In-With-X: signs in
   * existing linked wallets, attaches to an active same-site session, or
   * provisions `wallet-<chain>-<hash>` for first-seen wallets when the app
   * allows registration) or `'login'` (strictly refuses unlinked wallets).
   */
  readonly method?: 'signup' | 'login'
  /**
   * The address this wallet registers or confirms, and the one-time code IAM mailed
   * to it (`client.sendCode`). Every account holds an address a code proved, so a
   * first-seen wallet creates an account only with both, and a wallet-only account
   * signs in only once it has supplied them. Without them IAM answers
   * `email_required` ({@link LoginResponse.walletEmail}).
   */
  readonly email?: string
  readonly code?: string
}

/**
 * Connect a wallet on `chain`, sign the IAM-minted challenge, and verify it —
 * resolving to the SAME {@link LoginResponse} the password login returns (so the
 * caller reuses one redirect path). Throws only on a programming/transport error
 * the UI can't act on; expected failures (user rejects, bad signature) come back
 * as `{ error }`.
 *
 * This is ALSO how a wallet is BOUND to an account that is already signed in.
 * IAM decides which from the caller it resolves at verify: a live same-site
 * session attaches the wallet to that identity, and no session signs in or signs
 * up. The client sequence is identical either way, so there is one wallet client
 * and no second one to keep in step — the caller just does something different
 * with the answer (onboarding stays put; login follows `redirectUrl`).
 *
 * `client.org.iamUrl` is the fetch base (HIP-0111 host-relative — the brand's
 * own `*.id` host), matching every other AuthClient call.
 */
export async function loginWithWalletChain(
  client: AuthClient,
  chain: Chain,
  ctx: WalletLoginContext = {},
  fetchImpl: typeof fetch = fetch,
  sign: WalletSigner = defaultSigner,
): Promise<LoginResponse> {
  const org = client.org

  // 1. Mint the challenge, then connect+sign atomically (the connector
  //    disconnects on failure). The nonce is fetched without an address — the
  //    controller treats (chain,address) as advisory and binds the real address
  //    from the SIGNED message, so there is no second round-trip to scope it.
  let proof: SignedProof
  try {
    const challenge = await fetchNonce(org, chain, fetchImpl)
    proof = await sign(chain, challenge)
  } catch (err) {
    return { error: errMessage(err) }
  }

  // 2. Verify the proof + routing at IAM. Type defaults to "login" (session
  //    cookie) server-side; a downstream redirectUri makes it the code flow.
  //    The routing is held as LoginParams because a sign-in IAM holds is
  //    finished on /v1/iam/login, and that post must carry the same request.
  const params: LoginParams = {
    clientId: ctx.clientId ?? org.clientId,
    application: org.appName,
    organization: org.loginOrg || undefined,
    redirectUri: ctx.redirectUri,
    state: ctx.state,
    nonce: ctx.nonce,
    codeChallenge: ctx.codeChallenge,
    codeChallengeMethod: ctx.codeChallengeMethod,
  }
  const url = new URL('/v1/iam/web3/verify', org.iamUrl)
  const res = await fetchImpl(url.toString(), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'include',
    body: JSON.stringify({
      // routing
      organization: params.organization ?? '',
      application: params.application,
      method: ctx.method ?? 'signup',
      clientId: params.clientId,
      redirectUri: params.redirectUri ?? '',
      state: params.state ?? '',
      scope: 'openid profile email',
      type: params.redirectUri ? 'code' : 'login',
      nonce: params.nonce ?? '',
      codeChallenge: params.codeChallenge ?? '',
      codeChallengeMethod: params.codeChallengeMethod ?? '',
      // proof
      chain: proof.chain,
      scheme: proof.scheme,
      address: proof.address,
      publicKey: proof.publicKey ?? '',
      message: proof.message,
      signature: proof.signature,
      extra: proof.extra ?? {},
      // the address the proof registers or confirms, with the code that proves it
      ...(ctx.email ? { email: ctx.email, code: ctx.code ?? '' } : {}),
    }),
  })

  return parseVerifyResponse(res, params, proof.address)
}

/** GET the CAIP-122 challenge for (chain) from IAM; throws on a non-ok payload. */
async function fetchNonce(
  org: Org,
  chain: Chain,
  fetchImpl: typeof fetch,
): Promise<LoginChallenge> {
  const url = new URL('/v1/iam/web3/nonce', org.iamUrl)
  url.searchParams.set('chain', chain)
  const res = await fetchImpl(url.toString(), { headers: { Accept: 'application/json' } })
  let body: Record<string, unknown> = {}
  try {
    body = (await res.json()) as Record<string, unknown>
  } catch {
    throw new Error(`web3 nonce: HTTP ${res.status} non-JSON response`)
  }
  if (!res.ok || body.status !== 'ok' || typeof body.data !== 'object' || body.data === null) {
    throw new Error(typeof body.msg === 'string' ? body.msg : `web3 nonce: HTTP ${res.status}`)
  }
  const d = body.data as Record<string, unknown>
  return {
    domain: String(d.domain ?? ''),
    uri: String(d.uri ?? ''),
    statement: typeof d.statement === 'string' ? d.statement : undefined,
    nonce: String(d.nonce ?? ''),
    issuedAt: String(d.issuedAt ?? ''),
    expirationTime: typeof d.expirationTime === 'string' ? d.expirationTime : undefined,
    version: typeof d.version === 'string' ? d.version : '1',
  }
}

/**
 * IAM's stable `code` for each way an address is refused at the wallet door
 * (hanzoai/iam internal/wallet, `CodeEmail*` and oidc.CodeEmailRequired), read by
 * code and never by prose.
 */
const WALLET_EMAIL_REFUSALS: Record<string, 'required' | 'invalid' | 'code'> = {
  email_required: 'required',
  email_invalid: 'invalid',
  email_code_invalid: 'code',
}

/**
 * Shape the `/v1/iam/web3/verify` response into a {@link LoginResponse}, mirroring
 * the password flow's `parseLoginResponse`: auth-code flow → a redirect back to
 * the downstream app; bare sign-in → land on onboarding.
 */
async function parseVerifyResponse(
  res: Response,
  params: LoginParams,
  address: string,
): Promise<LoginResponse> {
  let body: Record<string, unknown> = {}
  try {
    body = (await res.json()) as Record<string, unknown>
  } catch {
    return { error: `HTTP ${res.status} non-JSON response` }
  }
  if (!res.ok || body.status === 'error') {
    const error = typeof body.msg === 'string' ? body.msg : `HTTP ${res.status}`
    // IAM's login branch refuses a wallet nobody holds with this one sentence
    // (hanzoai/iam internal/wallet/verify.go, errNoAccount). It is the one
    // refusal a person can do something about, so it is named rather than left
    // as text: the page parks the wallet and offers a sign-in that attaches it.
    const walletEmail = WALLET_EMAIL_REFUSALS[typeof body.code === 'string' ? body.code : '']
    return {
      error,
      unlinked: /no account is linked to this wallet/i.test(error),
      walletAddress: address,
      ...(walletEmail ? { walletEmail } : {}),
    }
  }
  const data = body.data

  // Held until the account's address is proven, as a password sign-in is
  // (parseLoginResponse): `data2.email` is where the code went, `""` when none is
  // on file, and the step that finishes it posts `params` to /v1/iam/login.
  if (data === 'RequiredEmail') {
    const sent = (typeof body.data2 === 'object' && body.data2 ? body.data2 : {}) as Record<string, unknown>
    return { walletAddress: address, emailRequired: { email: typeof sent.email === 'string' ? sent.email : '', params } }
  }

  // Auth-code (SSO) flow: a downstream redirectUri is present and `data` is the
  // minted code — hand back a fully-formed redirect to the app.
  if (params.redirectUri && typeof data === 'string' && data.length > 0) {
    const sep = params.redirectUri.includes('?') ? '&' : '?'
    return {
      walletAddress: address,
      redirectUrl: `${params.redirectUri}${sep}code=${encodeURIComponent(data)}&state=${encodeURIComponent(params.state ?? '')}`,
    }
  }

  // Bare portal sign-in: the IAM session cookie is set; land on onboarding —
  // identical to the password path so there is one post-login destination.
  return { walletAddress: address, redirectUrl: '/onboarding' }
}

function errMessage(err: unknown): string {
  if (err instanceof Error) return err.message
  return String(err)
}

// -- A wallet that has no account yet, attached to the one signed in next ----------
//
// IAM attaches a verified wallet to an EXISTING identity only when the verify
// arrives with that identity's own same-site session (verify.go: `in.Session`).
// So the order is: the wallet is refused ("no account is linked"), the person
// signs in the way they already can — email, password, a provider — and THEN the
// same wallet flow runs once more, now with a session, and IAM links it. From
// then on the wallet signs them in. The chain is parked in session storage
// because a provider sign-in leaves the page and returns through /callback.

const PARKED = 'hanzo_id_wallet_to_attach'

const parking = (): Storage | undefined =>
  typeof window === 'undefined' ? undefined : window.sessionStorage

/** Remember that `chain`'s wallet was refused for having no account, to attach after the next sign-in. */
export function parkWallet(chain: Chain, store: Storage | undefined = parking()): void {
  try {
    store?.setItem(PARKED, chain)
  } catch {
    /* no storage: the person can press the wallet again once signed in */
  }
}

/** The parked chain, if any, cleared on read. */
export function parkedWallet(store: Storage | undefined = parking()): Chain | null {
  try {
    const chain = store?.getItem(PARKED) ?? null
    store?.removeItem(PARKED)
    return chain && (CHAINS as readonly string[]).includes(chain) ? (chain as Chain) : null
  } catch {
    return null
  }
}

/**
 * After a sign-in: attach the parked wallet, if one was parked, by running the
 * wallet flow again with the session now live. Resolves to the flow's answer, or
 * null when nothing was parked. A refusal here — the person declines the second
 * signature, say — is not a failure of the sign-in that just happened, so callers
 * carry on with it either way; the wallet simply stays unattached.
 */
export async function attachParkedWallet(
  client: AuthClient,
  fetchImpl: typeof fetch = fetch,
  sign: WalletSigner = defaultSigner,
  store: Storage | undefined = parking(),
): Promise<LoginResponse | null> {
  const chain = parkedWallet(store)
  if (!chain) return null
  try {
    return await loginWithWalletChain(client, chain, {}, fetchImpl, sign)
  } catch (err) {
    return { error: errMessage(err) }
  }
}
