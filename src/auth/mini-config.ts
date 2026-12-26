import { z } from 'zod';

export const miniConfig = z.object({
  MAX_MINI_ORIGIN: z.url({ protocol: /^https$/, hostname: z.regexes.domain }).max(1024)
    .refine(value => URL.canParse(value) && new URL(value).origin === value && !new URL(value).port),
  MAX_MINI_PROXY_SECRET: z.string().regex(/^[a-f0-9]{64}$/i),
  MAX_BOT_TOKEN: z.string().trim().min(1),
});

export function configuredMini(env: NodeJS.ProcessEnv, demo: string) {
  const config = miniConfig.safeParse(env);
  if (config.success && (!demo || config.data.MAX_MINI_ORIGIN !== new URL(demo).origin)) return config.data;
}
