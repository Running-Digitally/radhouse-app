import { HTTPResult, SessionError, SessionIO } from './types';
import { object } from './transfer';

function resultBody(result: HTTPResult) {
  if (result.status >= 500) throw new SessionError('unavailable');
  if ((result.status >= 300 && result.status < 400) || result.status === 403) {
    throw new SessionError('gateway');
  }
  try {
    if (
      result.body.length <= 4096 &&
      /^application\/json(?:;|$)/i.test(result.contentType)
    ) {
      return object(JSON.parse(result.body));
    }
  } catch {
    // Server output must never be shown in a connection error.
  }
  throw new SessionError('incompatible');
}

// Confirm the deployed readiness AND signed-out auth contracts. A generic
// healthy web service, a setup wizard or an SSO redirect is not a workspace.
export async function verifyServer(
  io: SessionIO,
  origin: string,
  access: string,
  current: () => void,
) {
  async function probe(path: string) {
    current();
    const response = await io
      .request(origin + path, 'GET', access, '', '', '')
      .catch(() => {
        current();
        throw new SessionError('connection');
      });
    current();
    return { status: response.status, data: resultBody(response) };
  }
  const health = await probe('/healthz');
  if (health.data.status === 'setup') throw new SessionError('setup');
  if (
    health.status !== 200 ||
    health.data.status !== 'ready' ||
    health.data.scope !== 'web'
  ) {
    throw new SessionError('incompatible');
  }
  const auth = await probe('/auth/session');
  if (auth.status !== 401 || auth.data.error !== 'authentication_required') {
    throw new SessionError('incompatible');
  }
}
