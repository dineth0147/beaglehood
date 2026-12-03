import { env } from 'cloudflare:workers';
import { deleteSession, safeRedirectPath } from '@/app/auth';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  const url = new URL(req.url);
  const returnTo = safeRedirectPath(url.searchParams.get('return_to'), '/');
  const secure = url.protocol === 'https:' ? '; Secure' : '';

  const cookieHeader = req.headers.get('cookie') || '';
  const match = cookieHeader.match(/(?:^|;\s*)bh_session=([^;]*)/);
  let token: string | null = null;
  if (match) {
    try {
      token = decodeURIComponent(match[1]);
    } catch {}
  }

  if (token && env.DB) {
    try {
      await deleteSession(env.DB, token);
    } catch {}
  }

  const headers = new Headers();
  headers.set('Location', new URL(returnTo, url.origin).href);
  headers.set('Set-Cookie', `bh_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure}`);
  headers.set('Cache-Control', 'no-store');

  return new Response(null, { status: 302, headers });
}
