import { createHash } from 'node:crypto';
import { auth, gmail } from 'googleapis/build/src/apis/gmail/index.js';
import { z } from 'zod';
import { GmailProvider } from '../providers/gmail.js';

export const localOrigin = 'http://localhost:3000';
export const configSchema = z.object({
  GOOGLE_CLIENT_ID: z.string().trim().min(1),
  GOOGLE_CLIENT_SECRET: z.string().trim().min(1),
  GOOGLE_REDIRECT_URI: z.literal(localOrigin + '/auth/google/callback'),
  SESSION_SECRET: z.string().min(32),
  TOKEN_ENCRYPTION_KEY: z.string().regex(/^[a-f0-9]{64}$/i),
  DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
  PORT: z.literal('3000'),
  PUBLIC_BASE_URL: z.union([z.literal(''), z.httpUrl()]),
});
type Config = z.infer<typeof configSchema>;

export function googleAccess(config: Config, redirectUri: string = config.GOOGLE_REDIRECT_URI) {
  const client = () => new auth.OAuth2({
    clientId: config.GOOGLE_CLIENT_ID, clientSecret: config.GOOGLE_CLIENT_SECRET, redirectUri,
    transporterOptions: { timeout: 15_000 },
  });
  const provider = (oauth: ReturnType<typeof client>) =>
    new GmailProvider(gmail({ version: 'v1', auth: oauth, timeout: 15000, retry: false }));
  return {
    url(state: string, verifier: string) {
      const url = new URL(client().generateAuthUrl({
        access_type: 'offline', prompt: 'consent', state,
        scope: ['openid', 'https://www.googleapis.com/auth/userinfo.email', 'https://www.googleapis.com/auth/gmail.readonly'],
        code_challenge: createHash('sha256').update(verifier).digest('base64url'),
      }));
      url.searchParams.set('code_challenge_method', 'S256');
      return url.href;
    },
    async exchange(code: string, codeVerifier: string) {
      const oauth = client();
      const { tokens } = await oauth.getToken({ code, codeVerifier });
      if (!tokens.id_token || !tokens.access_token) throw new Error('Нет подтверждения');
      const ticket = await oauth.verifyIdToken({ idToken: tokens.id_token, audience: config.GOOGLE_CLIENT_ID });
      const claims = ticket.getPayload();
      if (!claims?.sub || !claims.email_verified || !claims.email) throw new Error('Ошибка идентификации');
      oauth.setCredentials(tokens);
      const { email } = await provider(oauth).profile();
      if (email.toLowerCase() !== claims.email.toLowerCase()) throw new Error('Другой аккаунт');
      return { subject: claims.sub, email, refresh: tokens.refresh_token };
    },
    mailbox(refresh: string) {
      const oauth = client();
      oauth.setCredentials({ refresh_token: refresh });
      return provider(oauth);
    },
    async revoke(refresh: string) {
      const result = await fetch('https://oauth2.googleapis.com/revoke', {
        method: 'POST', body: new URLSearchParams({ token: refresh }), signal: AbortSignal.timeout(8000),
      });
      return result.ok;
    },
  };
}
