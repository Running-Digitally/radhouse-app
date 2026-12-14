import { SessionError } from './types';

export type Access = Readonly<{ issuer: string; audience: string }>;
export type Server = Readonly<{ origin: string; access: Access | null }>;

// Parse the entire authority before passing it to any URL implementation.
// React Native, browsers and native transports differ on numeric hosts,
// backslashes, escaped characters, empty credentials and dot segments.
export function httpsOrigin(address: string): string {
  const input = address.trim();
  const match = /^(?:https:\/\/)?([a-z0-9.-]+)(?::([1-9]\d{0,4}))?\/?$/i.exec(
    input,
  );
  if (!match) throw new SessionError('address');
  const host = match[1].toLowerCase();
  const labels = host.split('.');
  const port = Number(match[2] ?? 443);
  const numeric = /^(?:[0-9]+|0x[0-9a-f]*)$/.test(labels[labels.length - 1]);
  if (
    host.length > 253 ||
    port > 65535 ||
    host === 'login.cloudflareaccess.org' ||
    labels.some(
      label => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label),
    ) ||
    (numeric &&
      (labels.length !== 4 ||
        labels.some(
          label => !/^(?:0|[1-9]\d{0,2})$/.test(label) || Number(label) > 255,
        )))
  )
    throw new SessionError('address');
  return 'https://' + host + (port === 443 ? '' : ':' + port);
}

export function serverConfig(address: string, access: Access | null): Server {
  const origin = httpsOrigin(address);
  if (!access) return { origin, access: null };
  let issuer;
  try {
    issuer = httpsOrigin(access.issuer);
  } catch {
    throw new SessionError('accessConfig');
  }
  const audience = access.audience.trim().toLowerCase();
  if (
    !/^https:\/\/[a-z0-9-]+\.cloudflareaccess\.com$/.test(issuer) ||
    !/^[a-f0-9]{64}$/.test(audience)
  )
    throw new SessionError('accessConfig');
  return { origin, access: { issuer, audience } };
}

export function parseServer(raw: string): Server {
  const value = JSON.parse(raw);
  // Reject stale, malformed or incomplete profiles. Never silently downgrade Access.
  const server = serverConfig(value.origin, value.access);
  if (JSON.stringify(server) !== raw) throw new SessionError('invalid');
  return server;
}
