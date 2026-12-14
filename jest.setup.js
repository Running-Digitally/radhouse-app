jest.mock(
  'react-native-safe-area-context',
  () => require('react-native-safe-area-context/jest/mock').default,
);

jest.mock('react-native-keychain', () => ({
  ACCESSIBLE: { WHEN_UNLOCKED_THIS_DEVICE_ONLY: 'device-only' },
  ACCESS_CONTROL: { BIOMETRY_CURRENT_SET: 'current' },
  STORAGE_TYPE: { AES_GCM: 'KeystoreAESGCM' },
  getSupportedBiometryType: jest.fn(async () => null),
  hasGenericPassword: jest.fn(async () => false),
  getGenericPassword: jest.fn(async () => false),
  setGenericPassword: jest.fn(async () => true),
  resetGenericPassword: jest.fn(async () => true),
}));

jest.mock('react-native-webview', () => ({ WebView: 'WebView' }));
jest.mock('@react-native-firebase/app', () => ({ getApps: jest.fn(() => []) }));
jest.mock('@react-native-firebase/messaging', () => ({}));
