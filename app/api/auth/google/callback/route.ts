import { env } from 'cloudflare:workers';
import { createSession, getAdminEmails, safeRedirectPath } from '@/app/auth';

export const dynamic = 'force-dynamic';

function readCookie(cookieHeader: string | null, name: string): string | null {
  if (!cookieHeader) return null;
  const match = cookieHeader.match(new RegExp(`(?:^|;\\s*)${name}=([^;]*)`));
  if (!match) return null;
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return null;
  }
}

export async function GET(req: Request) {
  const url = new URL(req.url);
  const code = url.searchParams.get('code');
  const rawState = url.searchParams.get('state');
  const secure = url.protocol === 'https:' ? '; Secure' : '';

  let returnTo = '/';
  let stateNonce = '';
  if (rawState) {
    try {
      const parsed = JSON.parse(rawState);
      returnTo = safeRedirectPath(parsed?.returnTo, '/');
      if (typeof parsed?.nonce === 'string') stateNonce = parsed.nonce;
    } catch {}
  }

  const cookieNonce = readCookie(req.headers.get('cookie'), 'bh_oauth_state');
  const clearStateCookie = `bh_oauth_state=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure}`;

  const redirectWithError = (errorCode: string) => {
    const headers = new Headers();
    headers.set('Location', new URL(`/login?error=${encodeURIComponent(errorCode)}&return_to=${encodeURIComponent(returnTo)}`, url.origin).href);
    headers.set('Set-Cookie', clearStateCookie);
    headers.set('Cache-Control', 'no-store');
    return new Response(null, { status: 302, headers });
  };

  if (!code || !stateNonce || !cookieNonce || stateNonce !== cookieNonce) {
    return redirectWithError('auth_failed');
  }

  const clientId = (env as Record<string, any>)?.GOOGLE_CLIENT_ID || process.env.GOOGLE_CLIENT_ID;
  const clientSecret = (env as Record<string, any>)?.GOOGLE_CLIENT_SECRET || process.env.GOOGLE_CLIENT_SECRET;

  if (!clientId || !clientSecret) {
    return redirectWithError('credentials_missing');
  }

  try {
    const redirectUri = `${url.origin}/api/auth/google/callback`;
    const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code,
        client_id: clientId,
        client_secret: clientSecret,
        redirect_uri: redirectUri,
        grant_type: 'authorization_code',
      }),
    });

    if (!tokenRes.ok) {
      console.error('Failed to exchange code:', await tokenRes.text());
      return redirectWithError('token_exchange_failed');
    }

    const tokens = (await tokenRes.json()) as { access_token: string };

    const userinfoRes = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
      headers: { Authorization: `Bearer ${tokens.access_token}` },
    });

    if (!userinfoRes.ok) {
      return redirectWithError('profile_fetch_failed');
    }

    const profile = (await userinfoRes.json()) as {
      sub: string;
      email: string;
      email_verified?: boolean;
      name?: string;
      picture?: string;
    };

    if (!profile.sub || !profile.email || profile.email_verified === false) {
      return redirectWithError('email_unverified');
    }

    if (!env.DB) {
      throw new Error('Database unavailable');
    }

    const adminList = getAdminEmails();
    const isEmailAdmin = adminList.includes(profile.email.toLowerCase());

    const token = await createSession(env.DB, {
      userId: 'google:' + profile.sub,
      email: profile.email,
      name: profile.name || profile.email.split('@')[0],
      photo: profile.picture,
      provider: 'google',
      makeAdmin: isEmailAdmin,
    });

    const headers = new Headers();
    headers.set('Location', new URL(returnTo, url.origin).href);
    headers.append('Set-Cookie', clearStateCookie);
    headers.append('Set-Cookie', `bh_session=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000${secure}`);
    headers.set('Cache-Control', 'no-store');

    return new Response(null, { status: 302, headers });
  } catch (err: any) {
    console.error('OAuth callback error:', err);
    return redirectWithError('auth_callback_error');
  }
}
