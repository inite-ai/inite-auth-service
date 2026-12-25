import { bindDeploymentConfig, deploymentSetting } from '../deployment-config';

describe('deploymentSetting', () => {
  const saved = process.env.FRONTEND_URL;
  afterEach(() => {
    if (saved === undefined) delete process.env.FRONTEND_URL;
    else process.env.FRONTEND_URL = saved;
    bindDeploymentConfig({ get: () => undefined });
  });

  it('reads the environment when no application was built', () => {
    process.env.FRONTEND_URL = 'https://login.example';
    expect(deploymentSetting('FRONTEND_URL')).toBe('https://login.example');
    delete process.env.FRONTEND_URL;
    expect(deploymentSetting('FRONTEND_URL')).toBeUndefined();
  });

  it('reads the bound configuration first, and the environment for what it does not hold', () => {
    process.env.FRONTEND_URL = 'https://from-env.example';
    const values: Record<string, string> = { FRONTEND_URL: 'https://from-config.example' };
    bindDeploymentConfig({ get: (name: string) => values[name] });
    expect(deploymentSetting('FRONTEND_URL')).toBe('https://from-config.example');
    delete values.FRONTEND_URL;
    expect(deploymentSetting('FRONTEND_URL')).toBe('https://from-env.example');
  });
});
