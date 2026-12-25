// jose is ESM and ts-jest can't parse its dist entry. The HealthController
// pulls in JwksService whose source imports `jose`, so we stub jose
// before the import chain executes.
jest.mock('jose', () => ({
  importSPKI: jest.fn(),
  exportJWK: jest.fn(),
}));

import { Test, TestingModule } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { HealthController } from '../health.controller';
import { JwksService } from '../jwks.service';
import { MetricsService } from '../metrics.service';
import { SettingsService } from '../settings/settings.service';
import { fakeSettings } from '../settings/settings.test-fixture';

describe('HealthController', () => {
  let controller: HealthController;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      controllers: [HealthController],
      providers: [
        { provide: ConfigService, useValue: { get: jest.fn().mockReturnValue('https://auth.example.com') } },
        { provide: JwksService, useValue: { getJwks: jest.fn().mockReturnValue({ keys: [] }) } },
        { provide: MetricsService, useValue: { expose: jest.fn() } },
        { provide: SettingsService, useValue: fakeSettings({}) },
      ],
    }).compile();

    controller = module.get<HealthController>(HealthController);
  });

  describe('GET /health (liveness)', () => {
    // Liveness has no dependency to ask: the controller is built without a
    // database or a Redis handle, so an outage of either cannot change it.
    it('always returns ok without touching dependencies', () => {
      const result = controller.health();
      expect(result.status).toBe('ok');
      expect(result.service).toBe('inite-auth-service');
    });

    it('reports the version from package.json', () => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { version } = require('../../../package.json') as { version: string };
      expect(controller.health().version).toBe(version);
    });
  });
});
