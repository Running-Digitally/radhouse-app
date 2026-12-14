import React, { useState } from 'react';
import {
  KeyboardAvoidingView,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { TabBar } from './src/components/TabBar';
import { Connection } from './src/screens/Connection';
import { Chat } from './src/screens/Chat';
import { Library } from './src/screens/Library';
import { Browser } from './src/screens/Browser';
import { Terminal } from './src/screens/Terminal';
import { Settings } from './src/screens/Settings';
import { Destination, sampleTurns, Turn } from './src/workspace';
import { colors, styles } from './src/theme';
function Workspace() {
  const [turns, setTurns] = useState<readonly Turn[]>(sampleTurns);
  const [preview, setPreview] = useState(false);
  const [destination, setDestination] = useState<Destination>('Chat');
  const [notification, setNotification] = useState(false);
  function leave() {
    setTurns(sampleTurns);
    setPreview(false);
    setNotification(false);
    setDestination('Chat');
  }
  function screen() {
    switch (destination) {
      case 'Chat':
        return <Chat turns={turns} setTurns={setTurns} />;
      case 'Library':
        return <Library />;
      case 'Browser':
        return <Browser />;
      case 'Terminal':
        return <Terminal />;
      case 'Settings':
        return (
          <Settings
            signOut={leave}
            previewNotification={() => setNotification(true)}
          />
        );
    }
  }
  return (
    <SafeAreaView style={styles.screen}>
      {!preview && (
        <KeyboardAvoidingView
          style={styles.grow}
          behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        >
          <Connection preview={() => setPreview(true)} />
        </KeyboardAvoidingView>
      )}
      {preview && (
        <>
          <View style={appStyles.preview}>
            <Text style={styles.small}>Development preview · sample data</Text>
          </View>
          {notification && (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Open sample reply notification"
              style={appStyles.notification}
              onPress={() => {
                setDestination('Chat');
                setNotification(false);
              }}
            >
              <Text style={styles.body}>Your Radhouse reply is ready</Text>
              <Text style={styles.small}>
                Sample notification · tap to return to Chat
              </Text>
            </Pressable>
          )}
          <KeyboardAvoidingView
            style={styles.grow}
            behavior={Platform.OS === 'ios' ? 'padding' : undefined}
          >
            {screen()}
          </KeyboardAvoidingView>
          <TabBar destination={destination} select={setDestination} />
        </>
      )}
    </SafeAreaView>
  );
}
export default function App() {
  return (
    <SafeAreaProvider>
      <Workspace />
    </SafeAreaProvider>
  );
}
const appStyles = StyleSheet.create({
  preview: {
    paddingVertical: 6,
    alignItems: 'center',
    backgroundColor: colors.soft,
  },
  notification: {
    padding: 14,
    marginHorizontal: 16,
    borderRadius: 16,
    backgroundColor: colors.accent,
    gap: 4,
  },
});
