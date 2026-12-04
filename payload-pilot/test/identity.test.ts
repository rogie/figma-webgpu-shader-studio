import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import test from 'node:test'
import { readStudioSecret, sealStudioSecret } from '../src/pilot/identity-crypto.ts'
import { verifiedStudioEmail } from '../src/pilot/identity-email.ts'
import { isSameStudioOrigin, studioOrigin, studioReturnTo } from '../src/pilot/identity-origin.ts'
import {
  exchangeStudioOAuthTokens, makeStudioAuthorizationUrl, readFigmaIdentity, readGithubIdentity,
  studioMcpUrl, studioOAuthCallback,
} from '../src/pilot/identity-providers.ts'
import { startFakeFigmaOAuth, fakeFigmaAccounts } from './fake-figma-oauth.mjs'

function withEnv<T>(values: Record<string, string>, callback: () => Promise<T>) {
  const previous = Object.fromEntries(Object.keys(values).map((key) => [key, process.env[key]]))
  Object.assign(process.env, values)
  return callback().finally(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  })
}

test('OAuth returns to a local editor route and rejects alternate authorities', async () => {
  await withEnv({ STUDIO_BASE_PATH: '/studio/', STUDIO_ORIGIN: 'https://studio.example.com' }, async () => {
    const origin = studioOrigin()
    assert.equal(origin, 'https://studio.example.com')
    assert.equal(studioReturnTo('/studio/composer/id?panel=history#current', origin), '/studio/composer/id?panel=history#current')
    for (const candidate of [
      '//outside.invalid/', '/folder/..//outside.invalid/', '/%2e%2e//outside.invalid/',
      '/\\outside.invalid/', 'https://outside.invalid/', '/api/identity', '/figma/oauth/callback',
    ]) assert.equal(studioReturnTo(candidate, origin), '/studio/')
    assert.ok(isSameStudioOrigin(new Request(`${origin}/api/identity`, { headers: { Origin: origin } })))
    assert.equal(isSameStudioOrigin(new Request(`${origin}/api/identity`, { headers: { Origin: 'https://outside.invalid' } })), false)
  })
})

test('a reverse proxy with an internal loopback URL still requires a configured OAuth origin', async () => {
  await withEnv({ STUDIO_ORIGIN: '' }, async () => {
    assert.throws(() => studioOrigin(), /origin is not configured/)
    assert.equal(isSameStudioOrigin(new Request('http://localhost:4400/api/identity', {
      headers: { Origin: 'http://localhost:4400' },
    })), false)
  })
})

test('OAuth state and Figma tokens are authenticated and scoped', async () => {
  await withEnv({ STUDIO_SECRET: randomBytes(32).toString('base64url') }, async () => {
    const credentials = { accessToken: 'test-token', refreshToken: 'test-refresh' }
    const sealed = sealStudioSecret(credentials, 'identity-mcp:alice')
    assert.ok(!sealed.includes(credentials.accessToken))
    assert.notEqual(sealed, sealStudioSecret(credentials, 'identity-mcp:alice'))
    assert.deepEqual(readStudioSecret(sealed, 'identity-mcp:alice'), credentials)
    assert.equal(readStudioSecret(sealed, 'identity-mcp:bob'), null)
    const bytes = Buffer.from(sealed, 'base64url')
    bytes[29] ^= 1
    assert.equal(readStudioSecret(bytes.toString('base64url'), 'identity-mcp:alice'), null)
  })
})

test('GitHub accepts only an independently verified workplace email', async () => {
  const mock = (verified: boolean) => async (url: string) => {
    if (url.endsWith('/user')) return Response.json({ id: 300, login: 'fixture', email: 'forged@figma.com' })
    return Response.json([{ email: 'fixture@figma.com', verified, primary: true }])
  }
  await assert.rejects(readGithubIdentity({ accessToken: 'fixture' }, mock(false) as typeof fetch), { code: 'oauth_email_not_allowed' })
  assert.deepEqual(await readGithubIdentity({ accessToken: 'fixture' }, mock(true) as typeof fetch), {
    provider: 'github', subject: '300', email: 'fixture@figma.com', name: 'fixture', avatarUrl: undefined,
  })
  assert.equal(verifiedStudioEmail(' user@figma.com.other.invalid '), null)
})

test('GitHub sign-in targets its dedicated callback with PKCE and keeps client credentials server-side', async () => {
  await withEnv({ STUDIO_GITHUB_CLIENT_ID: 'fixture-id', STUDIO_GITHUB_CLIENT_SECRET: 'fixture-secret' }, async () => {
    const callback = studioOAuthCallback('https://studio.example.com', 'github-signin')
    const authorization = makeStudioAuthorizationUrl('github-signin', callback, 'fixture-state', 'fixture-verifier')
    assert.equal(authorization.origin, 'https://github.com')
    assert.equal(authorization.searchParams.get('scope'), 'read:user user:email')
    assert.equal(authorization.searchParams.get('code_challenge_method'), 'S256')
    assert.equal(authorization.searchParams.get('redirect_uri'), 'https://studio.example.com/github/oauth/callback')
    assert.ok(!authorization.href.includes('fixture-secret'))
    const fetcher = async (url: string, init: RequestInit) => {
      assert.equal(url, 'https://github.com/login/oauth/access_token')
      assert.deepEqual(Object.fromEntries(init.body as URLSearchParams), {
        code: 'fixture-code', code_verifier: 'fixture-verifier', redirect_uri: callback,
        client_id: 'fixture-id', client_secret: 'fixture-secret',
      })
      return Response.json({ access_token: 'fixture-token' })
    }
    const token = await exchangeStudioOAuthTokens('github-signin', {
      grant_type: 'authorization_code', code: 'fixture-code', code_verifier: 'fixture-verifier', redirect_uri: callback,
    }, fetcher as typeof fetch)
    assert.equal(token.accessToken, 'fixture-token')
  })
})

test('Figma sign-in uses PKCE and preserves the provider ID exactly', async () => {
  const studio = 'http://127.0.0.1:39998'
  const fake = await startFakeFigmaOAuth({ studioOrigin: studio })
  try {
    await withEnv({ STUDIO_ORIGIN: studio, ...fake.env }, async () => {
      const callback = studioOAuthCallback(studio, 'figma-signin')
      const state = randomBytes(32).toString('base64url')
      const verifier = randomBytes(32).toString('base64url')
      const url = makeStudioAuthorizationUrl('figma-signin', callback, state, verifier)
      const consent = await fetch(url)
      assert.equal(consent.status, 200)
      const account = fakeFigmaAccounts[0]
      const approval = await fetch(new URL(`/approve?${new URLSearchParams({ state, account: account.id })}`, fake.origin), { redirect: 'manual' })
      assert.equal(approval.status, 303)
      const next = new URL(approval.headers.get('location') || '')
      assert.equal(next.searchParams.get('state'), state)
      const code = next.searchParams.get('code') || ''
      const body = { grant_type: 'authorization_code', code, redirect_uri: callback }
      await assert.rejects(exchangeStudioOAuthTokens('figma-signin', { ...body, code_verifier: 'wrong' }), { code: 'figma_oauth_invalid_grant' })
      const tokens = await exchangeStudioOAuthTokens('figma-signin', { ...body, code_verifier: verifier })
      assert.equal((await readFigmaIdentity(tokens)).subject, account.id)
      await assert.rejects(readFigmaIdentity({ ...tokens, userId: fakeFigmaAccounts[1].id }), { code: 'oauth_profile_missing' })
      await assert.rejects(exchangeStudioOAuthTokens('figma-signin', { ...body, code_verifier: verifier }), { code: 'figma_oauth_invalid_grant' })
    })
  } finally {
    await fake.close()
  }
})

test('production sign-in and shader-library credentials only reach production Figma', async () => {
  await withEnv({
    STUDIO_FIGMA_ENVIRONMENT: 'production',
    STUDIO_FIGMA_SIGNIN_OAUTH_CLIENT_ID: 'signin-id',
    STUDIO_FIGMA_SIGNIN_OAUTH_CLIENT_SECRET: 'signin-secret',
    STUDIO_FIGMA_OAUTH_CLIENT_ID: 'mcp-id',
    STUDIO_FIGMA_OAUTH_CLIENT_SECRET: 'mcp-secret',
    FIGMA_MCP_URL: 'https://mcp.staging.figma.com/mcp',
    FIGMA_SIGNIN_OAUTH_TOKEN_URL: 'https://api.staging.figma.com/v1/oauth/token',
  }, async () => {
    const callback = 'https://studio.example.com/figma/oauth/callback'
    const signIn = makeStudioAuthorizationUrl('figma-signin', callback, 'state', 'verifier')
    const connect = makeStudioAuthorizationUrl('figma-connect', callback, 'state', 'verifier')
    assert.equal(signIn.origin + signIn.pathname, 'https://www.figma.com/oauth')
    assert.equal(signIn.searchParams.get('scope'), 'current_user:read')
    assert.equal(connect.origin + connect.pathname, 'https://www.figma.com/oauth/mcp')
    assert.equal(connect.searchParams.get('resource'), 'https://mcp.figma.com/mcp')
    assert.equal(studioMcpUrl(), 'https://mcp.figma.com/mcp')

    for (const flow of ['figma-signin', 'figma-connect'] as const) {
      await exchangeStudioOAuthTokens(flow, { code: 'fixture' }, (async (url: string) => {
        assert.equal(url, 'https://api.figma.com/v1/oauth/token')
        return Response.json({ access_token: 'fixture' })
      }) as typeof fetch)
    }
    await assert.rejects(readFigmaIdentity({ accessToken: 'fixture' }, (async (url: string) => {
      assert.equal(url, 'https://api.figma.com/v1/me')
      return Response.json({ id: '100', email: 'fixture@figma.com', email_verified: false })
    }) as typeof fetch), { code: 'oauth_email_not_allowed' })
  })
})

test('the same-origin Figma proxy supports library, plan, and version-write contracts', async () => {
  const studio = 'http://127.0.0.1:39998'
  const fake = await startFakeFigmaOAuth({ studioOrigin: studio })
  try {
    await withEnv({ STUDIO_ORIGIN: studio, ...fake.env }, async () => {
      const { runFigmaShaderOperation } = await import('../src/pilot/figma-mcp.ts')
      const callback = studioOAuthCallback(studio, 'figma-connect')
      const state = randomBytes(32).toString('base64url')
      const verifier = randomBytes(32).toString('base64url')
      assert.equal((await fetch(makeStudioAuthorizationUrl('figma-connect', callback, state, verifier))).status, 200)
      const approval = await fetch(new URL(`/approve?${new URLSearchParams({ state, account: fakeFigmaAccounts[0].id })}`, fake.origin), { redirect: 'manual' })
      const destination = new URL(approval.headers.get('location') || '')
      const { accessToken } = await exchangeStudioOAuthTokens('figma-connect', {
        grant_type: 'authorization_code', code: destination.searchParams.get('code') || '', redirect_uri: callback, code_verifier: verifier,
      })
      async function result(body: Parameters<typeof runFigmaShaderOperation>[1]) {
        const response = await runFigmaShaderOperation(accessToken, body)
        assert.equal(response.status, 200, await response.clone().text())
        return response.json()
      }
      assert.deepEqual(await result({ op: 'test' }), { ok: true })
      assert.equal((await result({ op: 'list', kind: 'effect' })).items[0].id, 'fixture-shader')
      assert.equal((await result({ op: 'get', id: 'fixture-shader' })).mainTs, 'export const fixture = true;')
      assert.equal((await result({ op: 'plans' })).plans[0].key, 'team::101')
      assert.equal((await result({ op: 'create', name: 'Fixture', description: 'Test shader', planKey: 'team::101', kind: 'effect' })).id, 'fixture-created')
      assert.equal((await result({ op: 'update', id: 'fixture-shader', kind: 'effect', mainTs: 'export const fixture = true;', commitMessage: 'Update fixture' })).version, 'fixture-version')
      assert.ok(fake.calls.every((call) => call.account === fakeFigmaAccounts[0].id))
    })
  } finally {
    await fake.close()
  }
})
