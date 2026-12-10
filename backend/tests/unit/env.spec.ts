import { loadEnv, resetEnvCache } from '../../src/config/env';

describe('env', () => {
  beforeEach(() => resetEnvCache());

  it('applies defaults', () => {
    const env = loadEnv({ DATABASE_URL: 'postgresql://x', JWT_SECRET: 'a'.repeat(32) });
    expect(env.PORT).toBe(3000);
    expect(env.JWT_ACCESS_TTL_SECONDS).toBe(900);
    expect(env.S3_FORCE_PATH_STYLE).toBe(true);
    expect(env.OPENAPI_VALIDATION).toBe(false);
  });

  it('rejects missing secrets', () => {
    expect(() => loadEnv({ DATABASE_URL: 'postgresql://x' })).toThrow(/JWT_SECRET/);
  });
});
