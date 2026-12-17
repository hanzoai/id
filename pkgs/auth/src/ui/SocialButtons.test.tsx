/**
 * What the sign-in strip OFFERS, mounted for real.
 *
 * The rule under test is one sentence: a button appears exactly when the server
 * can complete what it starts. That was previously unverifiable — the runner
 * collected no .tsx and had no document — so the strip could lose a whole sign-in
 * method with both gates green, which is what happened to the wallet.
 */
import { afterEach, test, vi } from 'vitest'
import assert from 'node:assert/strict'
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import type { Org } from '@hanzo/id-shared'
import { createAuthClient } from '../client'
import { SocialButtons } from './SocialButtons'

// The wallet libraries are the browser's, not this test's: the signer the flow lazy-loads
// answers with a fixed proof, so what is under test is what the page does with IAM's answers.
vi.mock('@hanzo/id-connect/login', () => ({
  loginWithWallet: async ({ chain }: { chain: string }) => ({
    proof: {
      chain,
      scheme: 'secp256k1-eip191',
      address: '0xabc0000000000000000000000000000000000def',
      message: 'rendered CAIP-122 message',
      signature: '0xdeadbeef',
    },
  }),
}))

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function org(): Org {
  return {
    orgId: 'hanzo',
    iamUrl: 'https://hanzo.id',
    iamIssuer: 'https://hanzo.id',
    clientId: 'hanzo-console',
    appName: 'hanzo-console',
    publicOrigin: 'https://hanzo.id',
    brandPackage: '@hanzo/brand',
  } as Org
}

/**
 * An IAM double answering both descriptors the strip reads, with the shapes live
 * prod returns: auth/application carries the app's provider list (already filtered by
 * IAM's own `offerable`), auth/methods carries the binary's capabilities.
 */
function iam(opts: { providers?: unknown[]; chains?: string[] }) {
  const json = (payload: unknown) =>
    new Response(JSON.stringify(payload), { status: 200, headers: { 'Content-Type': 'application/json' } })
  return (async (input: RequestInfo | URL) => {
    const url = input.toString()
    if (url.includes('/auth/methods')) {
      return json({ status: 'ok', data: { web3: (opts.chains ?? []).length > 0, web3Chains: opts.chains ?? [] } })
    }
    return json({
      status: 'ok',
      data: { owner: 'admin', name: 'hanzo-console', organization: 'hanzo', providers: opts.providers ?? [] },
    })
  }) as unknown as typeof fetch
}

/** The buttons currently drawn, in DOM order, by their provider key. */
function drawn(): (string | undefined)[] {
  return [...document.querySelectorAll('[data-provider]')].map((b) => (b as HTMLElement).dataset.provider)
}

/** The whole column in DOM order — entries, rule and the credential slot alike. */
function column(): string[] {
  return [...document.querySelectorAll('[data-provider], .id-divider, form')].map((e) =>
    (e as HTMLElement).dataset.provider ?? (e.tagName === 'FORM' ? 'form' : 'rule'),
  )
}

/** Resolve when the strip has rendered (both descriptor reads have landed). */
async function settled(): Promise<void> {
  await waitFor(() => assert.ok(document.querySelector('.id-social')))
}

const google = {
  name: 'provider-google',
  canSignIn: true,
  provider: { name: 'provider-google', type: 'Google', clientId: '113591532635-real.apps.googleusercontent.com' },
}
const github = {
  name: 'provider-github',
  canSignIn: true,
  provider: { name: 'provider-github', type: 'GitHub', clientId: 'Iv23li3SYLoq40ExR6EN' },
}

// THE DEFECT. The wallet entry was built from the app's provider LIST, and IAM
// stopped publishing a web3 row there: the seeded provider-web3 is category "OAuth"
// with the unexpanded clientId `${IAM_WEB3_CLIENT_ID}`, IAM's `offerable` drops it,
// and all 80 apps that link it set canSignIn:false. Live auth/application for
// hanzo-console returns [provider-github, provider-google] and nothing else, so no
// wallet button was drawn on hanzo.id — while /v1/iam/web3/nonce answered a real
// CAIP-122 challenge for evm, solana and bitcoin, and a wallet-only account
// (provisioned by web3/verify, holding no password) had no way to sign in.
test('the wallet entry comes from the capability, with no provider row anywhere', async () => {
  render(
    <SocialButtons
      client={createAuthClient({ org: org(), fetchImpl: iam({ providers: [google, github], chains: ['evm', 'solana', 'bitcoin'] }) })}
    />,
  )
  await settled()

  assert.deepEqual(
    drawn(),
    ['google', 'github', 'web3'],
    'the descriptor carries NO web3 provider row, and the wallet entry must still be drawn',
  )
  // The wallet reads like every other entry in the strip — same verb, same
  // shape — because it IS the same action with a different credential. It
  // follows the strip's verb rather than carrying one of its own, which is what
  // makes the signup surface say "Sign up with Wallet" for free.
  assert.equal(
    document.querySelector('[data-wallet-connect="true"]')?.textContent,
    'Continue with Wallet',
  )
})

test('a provider row can no longer conjure a wallet the server cannot verify', async () => {
  // The inverse of the defect, and the reason this is a capability read rather than
  // a wider provider filter: a row is not a capability. If IAM's chain list is
  // empty, no wallet entry — whatever any app happens to link.
  const web3Row = {
    name: 'provider-web3',
    canSignIn: true,
    provider: { name: 'provider-web3', type: 'Web3Onboard', clientId: 'real-looking-id' },
  }
  render(
    <SocialButtons client={createAuthClient({ org: org(), fetchImpl: iam({ providers: [google, web3Row], chains: [] }) })} />,
  )
  await settled()

  assert.deepEqual(drawn(), ['google'], 'a linked provider row must not draw a wallet entry')
})

// The strip's order is a product decision that lived in PROVIDER_ORDER and must
// keep governing the wallet too, now that the wallet is not a provider row.
test('google leads and the wallet trails', async () => {
  render(
    <SocialButtons
      client={createAuthClient({ org: org(), fetchImpl: iam({ providers: [github, google], chains: ['evm'] }) })}
    />,
  )

  await settled()

  // The descriptor listed github FIRST; the strip still leads with google.
  assert.deepEqual(drawn(), ['google', 'github', 'web3'])
})

// Phone is the LAST way down the strip, under every federated entry and under the
// wallet. It is the one entry that starts nothing — it re-labels the field above —
// so it belongs at the bottom of a column read top to bottom. PROVIDER_ORDER says
// so; this asserts the DOM agrees, which is the part a JSX edit can break.
test('phone is the last entry drawn', async () => {
  render(
    <SocialButtons
      client={createAuthClient({ org: org(), fetchImpl: iam({ providers: [github, google], chains: ['evm'] }) })}
      kind="email"
      onKind={() => {}}
    />,
  )

  await settled()

  assert.deepEqual(drawn(), ['google', 'github', 'web3', 'phone'])
})

// THE ARRANGEMENT. The credential form opens the column, the rule follows it, and
// every other way in sits under the rule. Nothing else can hold this still:
// PROVIDER_ORDER is a list of names, and where the form and the rule fall among
// the drawn entries is only visible here.
test('the form leads, the rule follows it, and every other way in is under the rule', async () => {
  render(
    <SocialButtons
      client={createAuthClient({ org: org(), fetchImpl: iam({ providers: [github, google], chains: ['evm'] }) })}
      kind="email"
      onKind={() => {}}
    >
      <form />
    </SocialButtons>,
  )
  await settled()

  assert.deepEqual(column(), ['form', 'rule', 'google', 'github', 'web3', 'phone'])
})

// The rule separates the form from the entries under it, so it travels WITH the
// form and appears only when something follows. There is no prop for which side:
// the page has one arrangement, and a flag here would be a second way to answer a
// settled question.
test('the rule sits under the form, and only when something is under it', async () => {
  render(
    <SocialButtons client={createAuthClient({ org: org(), fetchImpl: iam({ providers: [google] }) })}>
      <form />
    </SocialButtons>,
  )
  await settled()
  assert.deepEqual(column(), ['form', 'rule', 'google'])

  // An app with no providers configured: the form is the whole way in, and a rule
  // under it would separate it from nothing. Second mount, not a re-render — the
  // empty case is a different component life.
  cleanup()
  render(
    <SocialButtons client={createAuthClient({ org: org(), fetchImpl: iam({}) })}>
      <form />
    </SocialButtons>,
  )
  await waitFor(() => assert.ok(document.querySelector('form')))
  assert.equal(document.querySelector('.id-divider'), null, 'nothing under it, no rule')
})

// The form must not wait on the two descriptor reads. It is why the page exists,
// and rendering it only once IAM has answered twice is a blank screen wherever IAM
// is slow — the component used to return null until then, which was safe when the
// form was a sibling and is not now that it is a child.
test('the credential form renders before the descriptors land', async () => {
  const never = (() => new Promise<Response>(() => {})) as unknown as typeof fetch
  render(
    <SocialButtons client={createAuthClient({ org: org(), fetchImpl: never })}>
      <form data-credential="true" />
    </SocialButtons>,
  )
  await waitFor(() => assert.ok(document.querySelector('[data-credential]')))
  assert.equal(document.querySelector('[data-provider]'), null, 'nothing resolved yet, so no entries')
})

// A chain nobody can sign is a dead end of the same kind as a dead OAuth button.
test('only chains this bundle can sign reach the chooser', async () => {
  render(
    <SocialButtons
      client={createAuthClient({
        org: org(),
        fetchImpl: iam({ chains: ['evm', 'solana', 'bitcoin', 'ton', 'xrp', 'polkadot', 'cardano'] }),
      })}
    />,
  )

  await settled()

  // No injected wallet in this document, so the entry reveals the chooser rather
  // than guessing — every offered family stays reachable from it.
  document.querySelector<HTMLButtonElement>('[data-wallet-connect="true"]')!.click()
  const chains = await waitFor(() => {
    const found = [...document.querySelectorAll('[data-chain]')].map((b) => (b as HTMLElement).dataset.chain)
    assert.ok(found.length > 0, 'the chooser did not open')
    return found
  })
  assert.deepEqual(chains, ['evm', 'solana', 'bitcoin', 'ton', 'xrp'],
    'polkadot and cardano have no connector here, so they must not be offered')
})

test('a hint naming the wallet is never launched as a federated provider', async () => {
  // The wallet does not go through the OAuth broker: naming it on the authorize
  // endpoint is refused ("provider is not a supported federation type") and
  // error-redirects the app — an OAuth failure where the person expected their
  // wallet. What keeps that unreachable is that `web3` is not a federated key, so
  // the hint matcher cannot resolve it however the row is configured. Here the row
  // is turned fully ON with a real-looking credential, which is the shape that
  // would otherwise walk straight into the broker.
  const web3Row = {
    name: 'provider-web3',
    canSignIn: true,
    canSignUp: true,
    provider: { name: 'provider-web3', type: 'Web3Onboard', clientId: 'a-real-looking-id' },
  }
  let started: boolean | null = null
  render(
    <SocialButtons
      client={createAuthClient({ org: org(), fetchImpl: iam({ providers: [github, web3Row], chains: ['evm'] }) })}
      autoStart="web3"
      onAutoStartResolved={(s) => {
        started = s
      }}
    />,
  )
  // Nothing was launched, so the caller drops to the form — which carries the
  // wallet button, reached by a click rather than by an OAuth error.
  await waitFor(() => assert.notEqual(started, null))
  assert.equal(started, false)
})

test('the wallet renders from the capability even with that row switched off', async () => {
  render(
    <SocialButtons
      client={createAuthClient({
        org: org(),
        fetchImpl: iam({
          // The row exactly as universe seeds it: OAuth-shaped, sign-in off.
          providers: [github, { name: 'provider-web3', canSignIn: false, provider: { name: 'provider-web3', type: 'Web3Onboard', clientId: '${IAM_WEB3_CLIENT_ID}' } }],
          chains: ['evm', 'solana'],
        }),
      })}
    />,
  )
  await settled()
  assert.deepEqual(drawn(), ['github', 'web3'])
})

// The phone entry replaced a text link under the field ("Use a phone number
// instead"), so every way in is now a button in one column. It SELECTS an
// identifier rather than starting a flow, which is why it is drawn only where a
// form exists to act on it and why it toggles rather than pointing one way.
test('the phone entry is drawn only when a form is there to switch', async () => {
  render(
    <SocialButtons
      client={createAuthClient({ org: org(), fetchImpl: iam({ providers: [github] }) })}
    />,
  )
  await settled()
  // No onKind: nothing to switch, so a "Continue with Phone" here would be a
  // button that changes nothing.
  assert.deepEqual(drawn(), ['github'])
})

test('the phone entry names the OTHER identifier, so one control switches both ways', async () => {
  let kind: 'email' | 'phone' = 'email'
  const client = createAuthClient({ org: org(), fetchImpl: iam({ providers: [github] }) })
  const { rerender } = render(
    <SocialButtons client={client} kind={kind} onKind={(k) => (kind = k)} />,
  )
  await settled()
  assert.deepEqual(drawn(), ['github', 'phone'])

  const entry = () => document.querySelector<HTMLButtonElement>('[data-provider="phone"]')!
  assert.equal(entry().textContent, 'Continue with Phone')
  entry().click()
  assert.equal(kind, 'phone', 'the click did not ask for a phone number')

  // Back the other way, from the SAME control — a one-way button would strand
  // somebody who picked phone by mistake with no route back to their email.
  rerender(<SocialButtons client={client} kind="phone" onKind={(k) => (kind = k)} />)
  await settled()
  assert.equal(entry().textContent, 'Continue with Email')
  entry().click()
  assert.equal(kind, 'email')
})

test('on mobile with zero injected wallets and provider_hint=wallet, opens deep-link handoff options preserving OIDC query', async () => {
  const origUa = navigator.userAgent
  Object.defineProperty(navigator, 'userAgent', {
    configurable: true,
    value: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1',
  })
  window.history.replaceState(
    {},
    '',
    '/login?client_id=hanzo-console&redirect_uri=https%3A%2F%2Fconsole.hanzo.ai%2Fauth%2Fcallback&state=st99&provider_hint=wallet',
  )
  try {
    render(
      <SocialButtons
        client={createAuthClient({ org: org(), fetchImpl: iam({ providers: [github], chains: ['evm', 'solana'] }) })}
      />,
    )
    await settled()
    const mobileAnchors = [...document.querySelectorAll<HTMLAnchorElement>('[data-mobile-wallet]')]
    assert.deepEqual(
      mobileAnchors.map((a) => a.dataset.mobileWallet),
      ['metamask', 'phantom', 'coinbase'],
    )
    assert.ok(mobileAnchors[0]!.href.startsWith('https://metamask.app.link/dapp/'))
    assert.ok(mobileAnchors[0]!.href.includes('state=st99'))
    assert.ok(mobileAnchors[1]!.href.startsWith('https://phantom.app/ul/browse/'))
    assert.ok(mobileAnchors[2]!.href.startsWith('https://go.cb-w.com/dapp?cb_url='))
  } finally {
    Object.defineProperty(navigator, 'userAgent', { configurable: true, value: origUa })
    window.history.replaceState({}, '', '/')
  }
})

// Every account holds an address a code proved, a wallet's included. IAM refuses a wallet
// sign-in with none (`email_required`), so the page asks for the address, has IAM mail a
// code to it, and signs the wallet again carrying both: the second post is the first
// post's proof, fresh, plus `email` and `code`.
test('a wallet refused for want of an address asks for one, then signs again with it and its code', async () => {
  const verifies: Record<string, unknown>[] = []
  const sends: Record<string, string>[] = []
  const json = (payload: unknown, status = 200) =>
    new Response(JSON.stringify(payload), { status, headers: { 'Content-Type': 'application/json' } })
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input.toString())
    if (url.pathname.endsWith('/auth/methods')) return json({ status: 'ok', data: { web3: true, web3Chains: ['evm'] } })
    if (url.pathname.endsWith('/auth/application')) {
      return json({ status: 'ok', data: { owner: 'admin', name: 'hanzo-console', id: 'admin/hanzo-console', organization: 'hanzo', providers: [] } })
    }
    if (url.pathname === '/v1/iam/web3/nonce') {
      return json({
        status: 'ok',
        data: { domain: 'hanzo.id', uri: 'https://hanzo.id', nonce: `N${verifies.length}`, issuedAt: '2026-01-01T00:00:00.000Z', version: '1' },
      })
    }
    if (url.pathname === '/v1/iam/verification-codes') {
      sends.push(Object.fromEntries(new URLSearchParams(String(init?.body))))
      return json({ status: 'ok' })
    }
    if (url.pathname === '/v1/iam/web3/verify') {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>
      verifies.push(body)
      return body.email
        ? json({ status: 'ok', data: 'AUTHCODE' })
        : json({ status: 'error', code: 'email_required', msg: 'web3: an email address is required', data: null }, 400)
    }
    return json({}, 404)
  }) as unknown as typeof fetch

  // The wallet flow reads the global fetch for its nonce and verify (the client's own
  // fetch serves the descriptors and the code send), so the double stands in for both.
  vi.stubGlobal('fetch', fetchImpl)
  render(<SocialButtons client={createAuthClient({ org: org(), fetchImpl })} postLoginRedirect="https://console.hanzo.ai/auth/callback" />)
  await settled()
  document.querySelector<HTMLButtonElement>('[data-wallet-connect="true"]')!.click()
  await waitFor(() => assert.ok(document.querySelector('[data-chain="evm"]')))
  document.querySelector<HTMLButtonElement>('[data-chain="evm"]')!.click()

  // The first attempt carried no address and is refused; the page asks for one.
  await waitFor(() => assert.ok(document.querySelector('[data-wallet-email="address"]'), 'the address step did not appear'))
  assert.equal(verifies.length, 1)
  assert.equal('email' in verifies[0]!, false)
  assert.equal(document.querySelector('[data-chain="evm"]'), null, 'the chooser gives way to the step')

  fireEvent.change(document.querySelector('input[type="email"]')!, { target: { value: 'ada@example.com' } })
  fireEvent.submit(document.querySelector('[data-wallet-email="address"]')!)
  await waitFor(() => assert.ok(document.querySelector('[data-wallet-email="code"]')))
  assert.equal(sends[0]!.dest, 'ada@example.com')
  assert.equal(sends[0]!.applicationId, 'admin/hanzo-console')
  assert.equal(verifies.length, 1, 'nothing is signed again until the code is typed')

  fireEvent.change(document.querySelector('input[inputmode="numeric"]')!, { target: { value: '123456' } })
  fireEvent.submit(document.querySelector('[data-wallet-email="code"]')!)
  await waitFor(() => assert.equal(verifies.length, 2))
  assert.equal(verifies[1]!.email, 'ada@example.com')
  assert.equal(verifies[1]!.code, '123456')
  assert.equal(verifies[1]!.signature, '0xdeadbeef', 'the second post carries a fresh proof of the wallet')
})
