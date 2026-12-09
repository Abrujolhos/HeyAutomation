import { describe, it, expect } from 'vitest';
import { psEnv } from '../src/security/psenv.js';

describe('psEnv', () => {
  it('never passes PSModulePath (any case) nor unrelated variables to powershell.exe 5.1', () => {
    const src = { SystemRoot: 'C:\\Windows', PSModulePath: 'C:\\Program Files\\PowerShell\\7\\Modules', psmodulepath: 'x', PATH: 'C:\\x', HEYAUTO_TOKEN: 'secret' };
    const env = psEnv(src);
    expect(Object.keys(env).map((k) => k.toLowerCase())).not.toContain('psmodulepath');
    expect(env.SystemRoot).toBe('C:\\Windows');
    expect(env.PATH).toBeUndefined();
    expect(env.HEYAUTO_TOKEN).toBeUndefined();
  });
  it('adds the explicit extra variables', () => {
    expect(psEnv({ SYSTEMROOT: 'C:\\W' }, { HEYAUTO_ACL_PATHS_B64: 'abc' })).toEqual({ SystemRoot: 'C:\\W', HEYAUTO_ACL_PATHS_B64: 'abc' });
  });
});
