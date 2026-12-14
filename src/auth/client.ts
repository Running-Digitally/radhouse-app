import {
  operations,
  excerpt,
  type Operation,
  type Excerpt,
} from '../terminal/protocol';
import type { Server } from './server';
import { verifyServer } from './verify';
import nacl from 'tweetnacl';
import {
  prepareSkill,
  readSkills,
  skillErrors,
  SkillError,
  type Skill,
} from '../chat/skillProtocol';
import type { Selection } from '../chat/inference';
import { lockedSession } from './biometrics';
import { decodeBase64, encodeBase64, decodeUTF8 } from 'tweetnacl-util';
import { decryptTransfer, object, tokenExpiry } from './transfer';
import {
  Credentials,
  HTTPResult,
  SessionError,
  SessionInfo,
  SessionIO,
  ReplyEvents,
} from './types';
import type { PushRegistration } from '../notifications/nativePush';

const localToken = /^[A-Za-z0-9_-]{40,200}$/;
const inferenceRejections: Record<string, number> = {
  inference_selection_invalid: 422,
  inference_catalog_unavailable: 503,
  inference_model_unavailable: 409,
  inference_thinking_unavailable: 409,
};
const terminalRejections: Record<string, number> = {
  terminal_invalid_context: 422,
  terminal_unavailable: 503,
  terminal_binding_unavailable: 409,
};
const readablePaths = new Set([
  '/auth/session',
  '/chat/history',
  '/chat/reply',
  '/chat/inference',
  '/chat/inference?refresh=true',
  '/chat/library',
  '/chat/agent-profile',
]);
function errorCode(result: HTTPResult): string | undefined {
  if (
    result.status < 400 ||
    !/^application\/json(?:;|$)/i.test(result.contentType) ||
    result.body.length > 4096
  )
    return;
  try {
    const value = object(JSON.parse(result.body)).error;
    return typeof value === 'string' ? value : undefined;
  } catch {
    // An unreadable response cannot establish whether admission happened.
    return;
  }
}
function checkHTTPStatus(
  result: HTTPResult,
  path: string,
  method: string,
  withExcerpt: boolean,
) {
  if (result.status >= 300 && result.status < 400) {
    throw new SessionError('expired');
  }
  const code = errorCode(result);
  if (
    path.startsWith('/auth/skill-security') &&
    result.status === 403 &&
    code === 'reauthentication_required'
  )
    throw new SkillError('reauthentication_required');
  if (path.startsWith('/auth/skill-security') && result.status === 409)
    throw new SessionError('locked');
  if (
    path === '/connections/skills' &&
    method === 'POST' &&
    code &&
    Object.hasOwn(skillErrors, code)
  ) {
    const needsPermission =
      code === 'reauthentication_required' || code === 'managed_by_host';
    if (
      result.status === (needsPermission ? 403 : 409) ||
      (code === 'invalid_skill' && result.status === 422)
    )
      throw new SkillError(code as keyof typeof skillErrors);
  }
  if (
    path === '/auth/reauthenticate' &&
    result.status === 401 &&
    code === 'invalid_credentials'
  )
    throw new SessionError('credentials');
  if (result.status === 401 || result.status === 403) {
    if (
      path === '/auth/login' &&
      result.status === 403 &&
      result.body.includes('request_origin_denied')
    ) {
      throw new SessionError('origin');
    }
    throw new SessionError(path === '/auth/login' ? 'credentials' : 'expired');
  }
  if (path === '/chat/messages' && method === 'POST' && code) {
    if (code === 'skill_unavailable' && result.status === 409)
      throw new SessionError('skill', true);
    if (withExcerpt && terminalRejections[code] === result.status)
      throw new SessionError('excerpt', true);
    if (inferenceRejections[code] === result.status)
      throw new SessionError('conflict', true);
  }
  if (result.status === 409) {
    throw new SessionError('conflict');
  }
  if (result.status === 404 && path.startsWith('/chat/push/')) {
    throw new SessionError('unsupported');
  }
  if (result.status < 200 || result.status >= 300) {
    throw new SessionError('unavailable');
  }
}
/** One owner session. Credentials never belong to React screen state. */
export type FollowupAction = { revision: number } & (
  | { action: 'progress'; progress: string }
  | { action: 'snooze'; days: 1 | 3 | 7 }
  | { action: 'research'; question: string }
  | { action: 'resume' | 'complete' | 'stop' }
);

export class SessionClient {
  private credentials: Credentials = { access: '', local: '' };
  private csrf = '';
  private epoch = 0;
  private writes: Promise<unknown> = Promise.resolve();
  private verified = false;
  private unsubscribe?: () => void;
  streamReply(id: string, events: ReplyEvents) {
    if (!this.credentials.local) throw new SessionError('expired');
    if (
      !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(id)
    )
      throw new SessionError('invalid');
    if (!this.io.streamReply) throw new SessionError('unsupported');
    this.unsubscribe?.();
    const epoch = this.epoch;
    let current = true;
    const stop = this.io.streamReply(id, this.credentials, {
      bytes: value => {
        if (current && epoch === this.epoch) events.bytes(value);
      },
      end: status => {
        if (current && epoch === this.epoch) events.end(status);
      },
    });
    const detach = () => {
      if (!current) return;
      current = false;
      if (this.unsubscribe === detach) this.unsubscribe = undefined;
      stop();
    };
    this.unsubscribe = detach;
    return detach;
  }
  constructor(private readonly io: SessionIO, readonly server: Server) {}
  get workspaceTab() {
    return this.io.workspaceTab;
  }
  private async verify(access: string, epoch: number) {
    await verifyServer(this.io, this.server.origin, access, () =>
      this.current(epoch),
    );
    this.current(epoch);
    await this.persist(() => {
      this.current(epoch);
      return this.io.remember();
    });
    this.current(epoch);
    this.credentials = { access, local: '' };
    this.verified = true;
  }
  async verifyDirect() {
    if (this.server.access || this.credentials.local)
      throw new SessionError('invalid');
    await this.verify('', this.epoch);
  }
  private current(epoch: number) {
    if (epoch !== this.epoch) {
      throw new SessionError('cancelled');
    }
  }
  private persist(action: () => Promise<unknown>) {
    this.writes = this.writes.catch(() => undefined).then(action);
    return this.writes;
  }
  private protectedSession = false;
  private prompting = false;
  get biometricsEnabled() {
    return this.protectedSession;
  }
  get biometricPrompt() {
    return this.prompting;
  }
  async biometricLabel() {
    return (await this.io.vault?.label()) ?? null;
  }
  private async withPrompt<T>(action: () => Promise<T>) {
    if (this.prompting) throw new SessionError('locked');
    this.prompting = true;
    try {
      return await action();
    } finally {
      this.prompting = false;
    }
  }
  async logout(): Promise<void> {
    this.protectedSession = false;
    const credentials = this.credentials;
    const csrf = this.csrf;
    this.epoch++;
    this.unsubscribe?.();
    this.verified = false;
    this.credentials = { access: '', local: '' };
    this.csrf = '';
    // Clear local authority even if remote revocation cannot be confirmed offline.
    const cleanup = this.persist(async () => {
      try {
        await this.io.clear();
      } finally {
        await this.io.clearCookies();
      }
    }).then(
      () => true,
      () => false,
    );
    let failure: unknown;
    try {
      if (credentials.local) {
        const response = await this.io.request(
          this.server.origin + '/auth/logout',
          'POST',
          credentials.access,
          credentials.local,
          csrf,
          '',
        );
        if (response.status !== 204 && response.status !== 401) {
          throw new SessionError('unavailable');
        }
      }
    } catch (error) {
      failure = error;
    }
    if (!(await cleanup)) throw new SessionError('storage');
    if (failure) throw failure;
  }
  private async json(
    path: string,
    credentials: Credentials,
    method = 'GET',
    body?: object,
  ) {
    const epoch = this.epoch;
    let result;
    try {
      result = await this.io.request(
        this.server.origin + path,
        method,
        credentials.access,
        credentials.local,
        this.csrf,
        body ? JSON.stringify(body) : '',
      );
    } catch {
      this.current(epoch);
      throw new SessionError('unavailable');
    }
    this.current(epoch);
    checkHTTPStatus(
      result,
      path,
      method,
      Boolean(body && Object.hasOwn(body, 'terminal_context')),
    );
    if (
      !result.contentType.toLowerCase().startsWith('application/json') ||
      result.body.length > 4194304
    ) {
      throw new SessionError('invalid');
    }
    try {
      return {
        data: object(JSON.parse(result.body)),
        token: result.sessionToken,
      };
    } catch {
      throw new SessionError('invalid');
    }
  }
  private sessionInfo(data: Record<string, unknown>): SessionInfo {
    if (
      typeof data.username !== 'string' ||
      typeof data.csrf_token !== 'string' ||
      !localToken.test(data.csrf_token)
    ) {
      throw new SessionError('invalid');
    }
    const features = object(data.features);
    if (Object.values(features).some(value => typeof value !== 'boolean')) {
      throw new SessionError('invalid');
    }
    this.csrf = data.csrf_token;
    return {
      username: data.username,
      features: features as Record<string, boolean>,
    };
  }
  async restore(unlock = false): Promise<SessionInfo | null> {
    const epoch = ++this.epoch;
    // Wait for an earlier logout/save before reading secure storage.
    await this.writes.catch(() => undefined);
    let raw = await this.io.load();
    this.current(epoch);
    this.protectedSession = raw === lockedSession;
    if (this.protectedSession) {
      const vault = this.io.vault;
      if (!unlock || !vault) throw new SessionError('locked');
      raw = (await this.withPrompt(() => vault.read('Unlock Radhouse')))
        .session;
      this.current(epoch);
    }
    if (!raw) {
      return null;
    }
    let credentials: Credentials;
    let username: string;
    try {
      const saved = object(JSON.parse(raw));
      if (
        saved.binding !== JSON.stringify(this.server) ||
        typeof saved.username !== 'string' ||
        !saved.username ||
        typeof saved.access !== 'string' ||
        typeof saved.local !== 'string' ||
        !localToken.test(saved.local)
      ) {
        throw new SessionError('invalid');
      }
      if (this.server.access)
        tokenExpiry(saved.access, this.io.now(), this.server.access);
      else if (saved.access !== '') throw new SessionError('invalid');
      username = saved.username;
      credentials = { access: saved.access, local: saved.local };
    } catch {
      await this.logout();
      return null;
    }
    try {
      const result = await this.json('/auth/session', credentials);
      this.current(epoch);
      if (result.data.username !== username) throw new SessionError('expired');
      const info = this.sessionInfo(result.data);
      await this.persist(() =>
        this.io.syncCookies(credentials.access, credentials.local),
      );
      this.current(epoch);
      this.credentials = credentials;
      return info;
    } catch (error) {
      this.current(epoch);
      if (error instanceof SessionError && error.kind === 'expired') {
        await this.logout();
        return null;
      }
      throw error; // Connectivity failures preserve the saved session for retry.
    }
  }
  async accessLogin(): Promise<void> {
    const config = this.server.access;
    if (!config) throw new SessionError('invalid');
    const epoch = this.epoch + 1;
    await this.logout();
    this.current(epoch);
    const seed = decodeBase64(await this.io.randomBytes());
    this.current(epoch);
    if (seed.length !== 32) {
      throw new SessionError('invalid');
    }
    const keys = nacl.box.keyPair.fromSecretKey(seed);
    seed.fill(0);
    try {
      const publicKey = encodeBase64(keys.publicKey)
        .replaceAll('+', '-')
        .replaceAll('/', '_');
      const params = `token=${encodeURIComponent(publicKey)}&aud=${
        config.audience
      }`;
      const redirect = `${this.server.origin}/?${params}`;
      await this.io.openBrowser(
        `${
          this.server.origin
        }/cdn-cgi/access/cli?${params}&redirect_url=${encodeURIComponent(
          redirect,
        )}&send_org_token=true&edge_token_transfer=true`,
      );
      const deadline = this.io.now() + 600000;
      this.current(epoch);
      while (this.io.now() < deadline) {
        this.current(epoch);
        let result;
        try {
          result = await this.io.request(
            `https://login.cloudflareaccess.org/transfer/${publicKey}`,
            'GET',
            '',
            '',
            '',
            '',
          );
        } catch {
          this.current(epoch);
          await this.io.pause();
          continue;
        }
        this.current(epoch);
        if (result.status === 200) {
          const access = decryptTransfer(
            result.body,
            result.serviceKey,
            keys.secretKey,
          );
          tokenExpiry(access, this.io.now(), config);
          await this.verify(access, epoch);
          return;
        }
        if (
          (result.status >= 300 && result.status < 400) ||
          result.status >= 500
        ) {
          throw new SessionError('unavailable');
        }
        await this.io.pause();
        this.current(epoch);
      }
      throw new SessionError('pending');
    } finally {
      keys.secretKey.fill(0);
    }
  }
  async localLogin(
    username: string,
    password: string,
    code: string,
  ): Promise<SessionInfo> {
    const epoch = this.epoch;
    if (
      !this.verified ||
      this.credentials.local ||
      (this.server.access && !this.credentials.access) ||
      !username.trim() ||
      !password ||
      !/^([0-9]{6})?$/.test(code)
    ) {
      throw new SessionError('credentials');
    }
    if (this.server.access)
      tokenExpiry(this.credentials.access, this.io.now(), this.server.access);
    const result = await this.json('/auth/login', this.credentials, 'POST', {
      username: username.trim(),
      password,
      totp_code: code,
      remember_browser: true,
    });
    this.current(epoch);
    if (
      !localToken.test(result.token) ||
      result.data.username !== username.trim().toLowerCase()
    ) {
      throw new SessionError('invalid');
    }
    const info = this.sessionInfo(result.data);
    const credentials = { ...this.credentials, local: result.token };
    try {
      await this.persist(async () => {
        this.current(epoch);
        await this.io.save(
          JSON.stringify({
            binding: JSON.stringify(this.server),
            username: info.username,
            ...credentials,
          }),
        );
        this.current(epoch);
        await this.io.syncCookies(credentials.access, credentials.local);
      });
    } catch {
      // A partially installed viewer or secure record cannot survive a failed sign-in.
      this.current(epoch);
      this.credentials = credentials;
      await this.logout().catch(() => undefined);
      throw new SessionError('storage');
    }
    this.current(epoch);
    this.credentials = credentials;
    return info;
  }
  async read(path: string): Promise<Record<string, unknown>> {
    if (
      !readablePaths.has(path) &&
      !/^\/chat\/history\?before=[1-9]\d{0,12}$/.test(path) &&
      !/^\/chat\/messages\/[a-f0-9-]{36}$/.test(path) &&
      !/^\/chat\/responsibilities\/commitments(?:\/[a-f0-9-]{36})?$/.test(path)
    ) {
      throw new SessionError('invalid');
    }
    if (!this.credentials.local) {
      throw new SessionError('expired');
    }
    return (await this.json(path, this.credentials)).data;
  }
  private async security(suffix: string, body: object = {}) {
    if (!this.credentials.local || !this.csrf)
      throw new SessionError('expired');
    return (
      await this.json(
        '/auth/skill-security' + suffix,
        this.credentials,
        'POST',
        body,
      )
    ).data;
  }
  async skillPreference(verify?: boolean) {
    const data = await this.security(
      '',
      verify === undefined ? {} : { verify },
    );
    if (
      typeof data.verify !== 'boolean' ||
      (verify !== undefined && data.verify !== verify)
    )
      throw new SessionError('invalid');
    return data.verify;
  }
  private matches(raw: string) {
    const saved = object(JSON.parse(raw));
    return (
      saved.binding === JSON.stringify(this.server) &&
      saved.local === this.credentials.local &&
      saved.access === this.credentials.access &&
      Boolean(saved.local)
    );
  }
  async setBiometrics(enabled: boolean) {
    const epoch = this.epoch,
      vault = this.io.vault;
    if (
      !vault ||
      !this.credentials.local ||
      !this.csrf ||
      enabled === this.protectedSession
    )
      throw new SessionError('locked');
    await this.persist(async () => {
      this.current(epoch);
      if (!enabled) {
        const { session } = await this.withPrompt(() =>
          vault.read('Turn off biometric unlock'),
        );
        this.current(epoch);
        if (!this.matches(session)) throw new SessionError('locked');
        await this.security('/device', { public_key: '' });
        this.current(epoch);
        await this.io.save(session);
        this.protectedSession = false;
        await vault.clear();
        return;
      }
      const raw = await this.io.load();
      this.current(epoch);
      if (!raw || !this.matches(raw)) throw new SessionError('locked');
      const seed = decodeBase64(await this.io.randomBytes());
      this.current(epoch);
      if (seed.length !== 32) throw new SessionError('invalid');
      const keys = nacl.sign.keyPair.fromSeed(seed);
      keys.secretKey.fill(0);
      try {
        const receipt = await this.security('/device', {
          public_key: encodeBase64(keys.publicKey),
        });
        if (receipt.enabled !== true) throw new SessionError('invalid');
        this.current(epoch);
        await this.withPrompt(() => vault.write(raw, encodeBase64(seed)));
        this.current(epoch);
        await this.io.save(lockedSession);
        this.current(epoch);
        this.protectedSession = true;
      } catch (reason) {
        await vault.clear();
        throw reason;
      } finally {
        seed.fill(0);
      }
    });
    this.current(epoch);
  }
  async unlockSaved() {
    const epoch = this.epoch,
      vault = this.io.vault;
    if (!vault || !this.protectedSession) throw new SessionError('locked');
    const saved = await this.withPrompt(() => vault.read('Unlock Radhouse'));
    this.current(epoch);
    if (!this.matches(saved.session)) throw new SessionError('locked');
  }
  async verifySkillBiometrics() {
    const epoch = this.epoch,
      vault = this.io.vault;
    if (!vault || !this.protectedSession) throw new SessionError('locked');
    const { challenge } = await this.security('/challenge');
    if (typeof challenge !== 'string' || !/^[a-zA-Z0-9_-]{43}$/.test(challenge))
      throw new SessionError('invalid');
    const saved = await this.withPrompt(() => vault.read('Confirm skill save'));
    this.current(epoch);
    if (!this.matches(saved.session)) throw new SessionError('locked');
    const seed = decodeBase64(saved.seed);
    const keys = nacl.sign.keyPair.fromSeed(seed);
    seed.fill(0);
    try {
      const payload = decodeUTF8(
        'radhouse-skill-v1\n' + this.server.origin + '\n' + challenge,
      );
      const signature = encodeBase64(
        nacl.sign.detached(payload, keys.secretKey),
      );
      const data = await this.security('/verify', { signature });
      if (data.verified !== true) throw new SessionError('locked');
    } finally {
      keys.secretKey.fill(0);
    }
  }
  async skills() {
    if (!this.credentials.local) throw new SessionError('expired');
    return readSkills(
      (await this.json('/connections/skills', this.credentials)).data,
    );
  }
  async confirmSkillOwner(username: string, password: string, code: string) {
    if (!this.credentials.local || !this.csrf)
      throw new SessionError('expired');
    if (!password || password.length > 1024 || !/^([0-9]{6})?$/.test(code))
      throw new SessionError('credentials');
    const { data } = await this.json(
      '/auth/reauthenticate',
      this.credentials,
      'POST',
      { password, totp_code: code },
    );
    if (
      data.username !== username ||
      data.csrf_token !== this.csrf ||
      object(data.features).skills !== true ||
      typeof data.assurance_until !== 'string' ||
      !Number.isFinite(Date.parse(data.assurance_until))
    )
      throw new SessionError('expired');
  }
  async saveSkill(draft: Skill) {
    if (!this.credentials.local || !this.csrf)
      throw new SessionError('expired');
    const skill = prepareSkill(draft);
    const { data } = await this.json(
      '/connections/skills',
      this.credentials,
      'POST',
      skill,
    );
    if (data.state !== 'installed' || data.name !== skill.name)
      throw new SkillError('skill_unverified');
    return skill.name;
  }
  async terminal(operation: Operation, fields: object = {}) {
    if (!this.credentials.local || !this.csrf)
      throw new SessionError('expired');
    if (!operations.includes(operation)) throw new SessionError('invalid');
    return (
      await this.json('/chat/terminal/' + operation, this.credentials, 'POST', {
        ...fields,
        tab_id: this.workspaceTab,
      })
    ).data;
  }
  async send(
    requestId: string,
    text: string,
    inference: Selection | null = null,
    context?: Excerpt,
  ): Promise<Record<string, unknown>> {
    if (!this.credentials.local || !this.csrf) {
      throw new SessionError('expired');
    }
    if (
      !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(
        requestId,
      ) ||
      !text.trim() ||
      text.length > 16000
    ) {
      throw new SessionError('invalid');
    }
    return (
      await this.json('/chat/messages', this.credentials, 'POST', {
        request_id: requestId,
        text,
        attachments: [],
        ...(inference ? { inference } : {}),
        ...(context ? { terminal_context: excerpt(context) } : {}),
      })
    ).data;
  }
  async newRequestId(): Promise<string> {
    const bytes = decodeBase64(await this.io.randomBytes()).slice(0, 16);
    if (bytes.length !== 16) {
      throw new SessionError('invalid');
    }
    bytes[6] = (bytes[6] % 16) + 64;
    bytes[8] = (bytes[8] % 64) + 128;
    const hex = Array.from(bytes, b => b.toString(16).padStart(2, '0')).join(
      '',
    );
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(
      12,
      16,
    )}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  }

  async pushAvailable(): Promise<boolean> {
    if (!this.credentials.local) {
      throw new SessionError('expired');
    }
    try {
      const { data } = await this.json('/chat/push/status', this.credentials);
      return data.available === true;
    } catch (error) {
      if (error instanceof SessionError && error.kind === 'unsupported') {
        return false;
      }
      throw error;
    }
  }
  async commitmentDecision(
    identifier: string,
    decision: 'confirmed' | 'dismissed' | 'confirmed_followup',
  ) {
    if (
      !/^[a-f0-9-]{36}$/.test(identifier) ||
      !['confirmed', 'dismissed', 'confirmed_followup'].includes(decision)
    )
      throw new SessionError('invalid');
    if (!this.credentials.local) throw new SessionError('expired');
    return (
      await this.json(
        '/chat/responsibilities/commitments/' + identifier,
        this.credentials,
        'POST',
        { decision },
      )
    ).data;
  }
  async commitmentFollowup(identifier: string, action: FollowupAction) {
    if (
      !/^[a-f0-9-]{36}$/.test(identifier) ||
      !Number.isInteger(action.revision) ||
      action.revision < 1 ||
      ![
        'progress',
        'snooze',
        'resume',
        'complete',
        'stop',
        'research',
      ].includes(action.action) ||
      (action.action === 'research' &&
        (typeof action.question !== 'string' || action.question.length > 300))
    ) {
      throw new SessionError('invalid');
    }
    if (!this.credentials.local) throw new SessionError('expired');
    return (
      await this.json(
        '/chat/responsibilities/commitments/' + identifier,
        this.credentials,
        'POST',
        action,
      )
    ).data;
  }
  async commitmentControl(active: boolean) {
    if (typeof active !== 'boolean') throw new SessionError('invalid');
    if (!this.credentials.local) throw new SessionError('expired');
    return (
      await this.json(
        '/chat/responsibilities/commitments',
        this.credentials,
        'POST',
        { active },
      )
    ).data;
  }
  pushRegistration(
    installation: string,
    commitments = false,
  ): PushRegistration {
    if (
      !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(
        installation,
      )
    ) {
      throw new SessionError('invalid');
    }
    const epoch = this.epoch;
    const path = '/chat/push/devices/' + installation;
    const credentials = { ...this.credentials };
    const csrf = this.csrf;
    const change = async (method: string, body?: object) => {
      this.current(epoch);
      if (!this.credentials.local || !this.csrf) {
        throw new SessionError('expired');
      }
      await this.json(path, this.credentials, method, body);
    };
    return {
      register: async (token, platform) => {
        if (!/^[A-Za-z0-9_:.-]{20,4096}$/.test(token)) {
          throw new SessionError('invalid');
        }
        if (commitments) {
          const { data } = await this.json(
            '/chat/push/status',
            this.credentials,
          );
          if (data.commitments !== true) throw new SessionError('unsupported');
        }
        await change('PUT', {
          token,
          platform,
          ...(commitments ? { commitments: true } : {}),
        });
      },
      unregister: async () => {
        // Cleanup stays bound to the original session even after a new login.
        // The server also matches the stored session hash before deleting.
        const response = await this.io.request(
          this.server.origin + path,
          'DELETE',
          credentials.access,
          credentials.local,
          csrf,
          '',
        );
        if (response.status !== 200 && response.status !== 401) {
          throw new SessionError('unavailable');
        }
      },
    };
  }
}
