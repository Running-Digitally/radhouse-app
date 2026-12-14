import { notificationPreferences } from '../auth/native';
import { SessionClient } from '../auth/client';
import { NotificationConnection } from './connection';
import { NativePush } from './nativePush';

export const createMobileNotifications = (client: SessionClient) =>
  new NotificationConnection(
    client,
    new NativePush(),
    notificationPreferences(client.server),
  );
