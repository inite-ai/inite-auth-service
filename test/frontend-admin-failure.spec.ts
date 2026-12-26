import { failure, reasonOf } from '../frontend/components/admin/failure';

describe('what an admin action says when it fails', () => {
  it('names the action and the reason the server gave', () => {
    const refused = { response: { status: 400, data: { detail: 'redirect_uri must be https', message: 'Bad Request' } } };
    expect(failure('Failed to create client', refused)).toBe('Failed to create client: redirect_uri must be https');
  });

  it('falls back to the message, then to an OAuth error description', () => {
    expect(reasonOf({ response: { status: 409, data: { message: 'Slug already taken' } } })).toBe('Slug already taken');
    expect(reasonOf({ response: { status: 400, data: { error: 'invalid_request', error_description: 'bad scope' } } })).toBe('bad scope');
  });

  it('joins the list a validation refusal carries', () => {
    expect(reasonOf({ response: { status: 400, data: { message: ['name must be a string', 'slug is too short'] } } })).toBe(
      'name must be a string; slug is too short',
    );
  });

  it('says the service did not answer when there was no response', () => {
    expect(reasonOf(new Error('Network Error'))).toMatch(/did not answer/);
    expect(reasonOf(undefined)).toMatch(/did not answer/);
  });

  it('tells a restart from a refusal when the body is a proxy page', () => {
    expect(reasonOf({ response: { status: 502, data: '<html>Bad Gateway</html>' } })).toMatch(/not answering \(HTTP 502\)/);
    expect(reasonOf({ response: { status: 429, data: {} } })).toMatch(/too many requests/);
    expect(reasonOf({ response: { status: 404, data: {} } })).toBe('HTTP 404');
  });
});
