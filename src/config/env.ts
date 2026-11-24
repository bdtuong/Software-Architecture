import { z } from 'zod';

const envSchema = z.object({
  NODE_ENV: z
    .enum(['development', 'test', 'production'])
    .default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  DATABASE_URL: z.string().url().startsWith('postgresql://'),
  JWT_SECRET: z.string().min(32),
  DEMO_ENABLED: z.enum(['true', 'false']).default('false'),
});

export function loadEnv(source: NodeJS.ProcessEnv = process.env) {
  const env = envSchema.parse(source);
  if (env.NODE_ENV === 'production' && env.DEMO_ENABLED === 'true')
    throw new Error('Demo endpoints cannot run in production');
  return env;
}
