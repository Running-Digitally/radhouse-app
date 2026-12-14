import React from 'react';
import { render, fireEvent, waitFor } from '@testing-library/react-native';
import * as Keychain from 'react-native-keychain';
import { biometricVault, biometricLabel } from '../src/auth/biometrics';
import { SessionClient } from '../src/auth/client';
import { SkillError } from '../src/chat/skillProtocol';
import { SignInSettings } from '../src/screens/SignInSettings';

test('protected storage requires current enrollment, exact binding and a successful read back', async () => {
  const vault = biometricVault('one');
  jest
    .mocked(Keychain.getSupportedBiometryType)
    .mockResolvedValue('FaceID' as never);
  expect(await biometricLabel()).toBe('Face ID');
  const session = JSON.stringify({ binding: 'one' });
  const item = {
    password: JSON.stringify({ session, seed: 'test seed' }),
    storage: 'KeystoreAESGCM',
  };
  jest.mocked(Keychain.getGenericPassword).mockResolvedValue(item as never);
  await vault.write(session, 'test seed');
  expect(Keychain.setGenericPassword).toHaveBeenCalledWith(
    'radhouse-biometric',
    item.password,
    expect.objectContaining({
      accessControl: 'current',
      accessible: 'device-only',
    }),
  );
  await expect(biometricVault('two').read('Unlock')).rejects.toMatchObject({
    kind: 'locked',
  });
  jest.mocked(Keychain.getGenericPassword).mockResolvedValue(false);
  await expect(vault.write(session, 'test seed')).rejects.toMatchObject({
    kind: 'locked',
  });
  expect(Keychain.resetGenericPassword).toHaveBeenCalled();
});
test('Settings exposes the default, an optional stricter preference and biometric unlock', async () => {
  const skillPreference = jest.fn(async (value = false) => value);
  const setBiometrics = jest.fn(async () => undefined);
  const confirmSkillOwner = jest.fn(async () => undefined);
  const client = {
    skillPreference,
    biometricLabel: async () => 'Face ID',
    setBiometrics,
    confirmSkillOwner,
  };
  const view = render(
    <SignInSettings
      client={client as unknown as SessionClient}
      username="owner"
      expired={jest.fn()}
    />,
  );
  fireEvent.press(await view.findByText('Use Face ID'));
  await view.findByText('Biometric unlock is on.');
  expect(setBiometrics).toHaveBeenCalledWith(true);
  skillPreference.mockRejectedValueOnce(
    new SkillError('reauthentication_required'),
  );
  fireEvent.press(view.getByText('Require verification after 10 minutes'));
  fireEvent.changeText(
    await view.findByLabelText('Owner password'),
    'synthetic password',
  );
  fireEvent.press(view.getByText('Confirm change'));
  await waitFor(() =>
    expect(confirmSkillOwner).toHaveBeenCalledWith(
      'owner',
      'synthetic password',
      '',
    ),
  );
  fireEvent.press(await view.findByText('Save after review'));
  await view.findByText('Require verification after 10 minutes');
  expect(skillPreference).toHaveBeenLastCalledWith(false);
});
