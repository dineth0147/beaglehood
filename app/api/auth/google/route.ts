import { env } from 'cloudflare:workers';
import { safeRedirectPath } from '@/app/auth';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  const url = new URL(req.url);
  const returnTo = safeRedirectPath(url.searchParams.get('return_to'), '/');

  const clientId = (env as Record<string, any>)?.GOOGLE_CLIENT_ID || process.env.GOOGLE_CLIENT_ID;
  if (!clientId) {
    return Response.redirect(
      new URL(`/login?error=google_not_configured&return_to=${encodeURIComponent(returnTo)}`, url.origin),
      302
    );
  }

  const nonce = crypto.randomUUID();
  const redirectUri = `${url.origin}/api/auth/google/callback`;
  const state = JSON.stringify({ returnTo, nonce });

  const googleAuthUrl = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  googleAuthUrl.searchParams.set('client_id', clientId);
  googleAuthUrl.searchParams.set('redirect_uri', redirectUri);
  googleAuthUrl.searchParams.set('response_type', 'code');
  googleAuthUrl.searchParams.set('scope', 'openid email profile');
  googleAuthUrl.searchParams.set('state', state);
  googleAuthUrl.searchParams.set('prompt', 'select_account');

  const secure = url.protocol === 'https:' ? '; Secure' : '';
  const headers = new Headers();
  headers.set('Location', googleAuthUrl.toString());
  headers.set('Set-Cookie', `bh_oauth_state=${encodeURIComponent(nonce)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=600${secure}`);
  headers.set('Cache-Control', 'no-store');

  return new Response(null, { status: 302, headers });
}
