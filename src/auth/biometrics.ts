import { Platform } from 'react-native';
import * as Keychain from 'react-native-keychain';
import { SessionError } from './types';

const service = 'com.runningdigitally.radhouse.biometric-session';
export const lockedSession = 'biometric-session-v1';

export async function biometricLabel() {
  try {
    const type = await Keychain.getSupportedBiometryType();
    if (!type) return null;
    if (type === 'FaceID') return 'Face ID';
    if (type === 'TouchID') return 'Touch ID';
    return 'biometrics';
  } catch {
    return null;
  }
}

export async function clearProtected() {
  await Keychain.resetGenericPassword({ service });
  if (await Keychain.hasGenericPassword({ service }))
    throw new SessionError('storage');
}

export function biometricVault(binding: string) {
  function options(title: string) {
    return {
      service,
      accessControl: Keychain.ACCESS_CONTROL.BIOMETRY_CURRENT_SET,
      authenticationPrompt: { title, cancel: 'Cancel' },
      ...(Platform.OS === 'android'
        ? { storage: Keychain.STORAGE_TYPE.AES_GCM }
        : {}),
    };
  }
  async function read(title: string) {
    try {
      const result = await Keychain.getGenericPassword(options(title));
      if (
        !result ||
        (Platform.OS === 'android' &&
          result.storage !== Keychain.STORAGE_TYPE.AES_GCM)
      )
        throw new Error();
      const { session, seed } = JSON.parse(result.password);
      if (
        typeof session !== 'string' ||
        typeof seed !== 'string' ||
        JSON.parse(session).binding !== binding
      )
        throw new Error();
      return { session, seed } as { session: string; seed: string };
    } catch {
      throw new SessionError('locked');
    }
  }
  return {
    label: biometricLabel,
    read,
    clear: clearProtected,
    async write(session: string, seed: string) {
      if (!(await biometricLabel()) || JSON.parse(session).binding !== binding)
        throw new SessionError('locked');
      try {
        const written = await Keychain.setGenericPassword(
          'radhouse-biometric',
          JSON.stringify({ session, seed }),
          {
            ...options('Protect your Radhouse sign-in'),
            accessible: Keychain.ACCESSIBLE.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
          },
        );
        if (
          !written ||
          (Platform.OS === 'android' &&
            written.storage !== Keychain.STORAGE_TYPE.AES_GCM)
        )
          throw new Error();
        const check = await read('Confirm biometric unlock');
        if (check.session !== session || check.seed !== seed) throw new Error();
      } catch {
        await clearProtected();
        throw new SessionError('locked');
      }
    },
  };
}
