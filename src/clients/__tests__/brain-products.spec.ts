import { loadManifests } from '../load';
import { deriveClient } from '../manifest';

it.each(['education', 'events', 'fund', 'mikefluff', 'neuralcosmology', 'nobodyquits'])('isolates %s non-personal Brain access', (id) => {
  const m = loadManifests().find((c) => c.clientId === id + '-brain');
  expect(deriveClient(m!)).toMatchObject({
    companyId: id,
    allowedGrants: ['client_credentials'],
    allowedScopes: ['brain:read', 'brain:write'],
    allowedAudiences: ['https://brain.inite.ai'],
    redirectUris: [],
    isPublic: false,
  });
});

it.each(['digital', 'floripa'])('keeps remote %s operations separate from application credentials', (id) => {
  const m = loadManifests().find((c) => c.clientId === id + '-brain-evidence')!;
  expect(m.secret?.name).toBe('BRAIN_EVIDENCE_CLIENT_SECRET');
  expect(deriveClient(m)).toMatchObject({
    companyId: id,
    allowedGrants: ['client_credentials'],
    allowedScopes: ['brain:read', 'brain:write'],
    allowedAudiences: ['https://brain.inite.ai'],
  });
});
