/**
 * The address every account holds, asked of a wallet — mounted for real.
 *
 * IAM refuses a wallet sign-in that carries no proven address. The step collects
 * one, has IAM mail a code to it, and hands the page the address and the code to sign
 * again with. What is under test is the order (address, then code, then the sign) and
 * that nothing is sent to IAM except what the person typed.
 */
import { afterEach, test } from 'vitest'
import assert from 'node:assert/strict'
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import type { Org } from '@hanzo/id-shared'
import { createAuthClient } from '../client'
import { WalletEmailStep } from './WalletEmailStep'

afterEach(cleanup)

function org(): Org {
  return {
    orgId: 'hanzo',
    iamUrl: 'https://hanzo.id',
    iamIssuer: 'https://hanzo.id',
    clientId: 'hanzo-app',
    appName: 'hanzo-app',
    publicOrigin: 'https://hanzo.id',
    brandPackage: '@hanzo/brand',
  } as Org
}

function mount(opts: { sendOk?: boolean; confirm?: (email: string, code: string) => Promise<string | null> } = {}) {
  const sends: Record<string, string>[] = []
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (new URL(input.toString()).pathname === '/v1/iam/verification-codes') {
      sends.push(Object.fromEntries(new URLSearchParams(String(init?.body))))
      return new Response(JSON.stringify(opts.sendOk === false ? { status: 'error', msg: 'cannot send' } : { status: 'ok' }), {
        status: 200,
      })
    }
    return new Response('{}', { status: 404 })
  }) as unknown as typeof fetch
  const confirmed: [string, string][] = []
  let cancelled = false
  render(
    <WalletEmailStep
      client={createAuthClient({ org: org(), fetchImpl })}
      application={async () => 'admin/hanzo-app'}
      reason="required"
      onConfirm={async (email, code) => {
        confirmed.push([email, code])
        return opts.confirm ? opts.confirm(email, code) : null
      }}
      onCancel={() => {
        cancelled = true
      }}
    />,
  )
  return { sends, confirmed, cancelled: () => cancelled }
}

const input = (type: string) => document.querySelector(`input[type="${type}"], input[inputmode="${type}"]`) as HTMLInputElement
const button = (text: string) =>
  [...document.querySelectorAll('button')].find((b) => b.textContent?.includes(text)) as HTMLButtonElement | undefined

test('it asks for the address first, sends the code to it, then signs with both', async () => {
  const { sends, confirmed } = mount()
  assert.ok(document.querySelector('[data-wallet-email="address"]'), 'the address is asked first')
  assert.equal(document.querySelector('input[inputmode="numeric"]'), null, 'no code field before a code was sent')

  fireEvent.change(input('email'), { target: { value: ' ada@example.com ' } })
  fireEvent.submit(document.querySelector('form')!)
  await waitFor(() => assert.ok(document.querySelector('[data-wallet-email="code"]'), 'the code step follows the send'))
  assert.equal(sends.length, 1)
  assert.equal(sends[0]!.dest, 'ada@example.com', 'the address is sent trimmed')
  assert.equal(sends[0]!.applicationId, 'admin/hanzo-app')
  assert.equal(sends[0]!.type, 'email')
  assert.equal(confirmed.length, 0, 'nothing is signed before the code is typed')

  fireEvent.change(input('numeric'), { target: { value: '12ab34 56' } })
  assert.equal(input('numeric').value, '123456', 'the code field keeps only the six digits')
  fireEvent.submit(document.querySelector('form')!)
  await waitFor(() => assert.equal(confirmed.length, 1))
  assert.deepEqual(confirmed[0], ['ada@example.com', '123456'])
})

test('an address IAM cannot send to stays on the address step and says so', async () => {
  const { confirmed } = mount({ sendOk: false })
  fireEvent.change(input('email'), { target: { value: 'ada@example.com' } })
  fireEvent.submit(document.querySelector('form')!)
  await waitFor(() => assert.match(document.body.textContent ?? '', /cannot send/))
  assert.ok(document.querySelector('[data-wallet-email="address"]'))
  assert.equal(confirmed.length, 0)
})

test('a refused code is shown on the code step, and the person can change the address or cancel', async () => {
  const { cancelled } = mount({ confirm: async () => 'the code is incorrect or has expired' })
  fireEvent.change(input('email'), { target: { value: 'ada@example.com' } })
  fireEvent.submit(document.querySelector('form')!)
  await waitFor(() => assert.ok(document.querySelector('[data-wallet-email="code"]')))
  fireEvent.change(input('numeric'), { target: { value: '000000' } })
  fireEvent.submit(document.querySelector('form')!)
  await waitFor(() => assert.match(document.body.textContent ?? '', /incorrect or has expired/))
  fireEvent.click(button('Use a different email')!)
  assert.ok(document.querySelector('[data-wallet-email="address"]'))
  fireEvent.click(button('Cancel')!)
  assert.equal(cancelled(), true)
})
