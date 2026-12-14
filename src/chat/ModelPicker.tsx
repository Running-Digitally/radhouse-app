import React from 'react';
import {
  Modal,
  Pressable,
  FlatList,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Action } from '../components/Action';
import { colors, styles } from '../theme';
import {
  Catalog,
  Selection,
  selectedModel,
  thinkingChoices,
} from './inference';

function Choice({
  label,
  selected,
  disabled,
  onPress,
}: Readonly<{
  label: string;
  selected: boolean;
  disabled?: boolean;
  onPress: () => void;
}>) {
  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityState={{ selected, disabled: Boolean(disabled) }}
      disabled={disabled}
      onPress={onPress}
      style={[
        local.choice,
        selected && local.selected,
        disabled && local.disabled,
      ]}
    >
      <Text style={styles.body}>
        {selected ? '●  ' : '○  '}
        {label}
      </Text>
    </Pressable>
  );
}
export function ModelPicker({
  visible,
  close,
  catalog,
  selection,
  select,
  refresh,
  loading,
  error,
}: Readonly<{
  visible: boolean;
  close: () => void;
  catalog: Catalog | null;
  selection: Selection | null;
  select: (value: Selection | null) => void;
  refresh: () => void;
  loading: boolean;
  error: string;
}>) {
  const model = selectedModel(catalog, selection);
  return (
    <Modal visible={visible} animationType="slide" onRequestClose={close}>
      <SafeAreaView style={styles.screen}>
        <View style={styles.page}>
          <Text accessibilityRole="header" style={styles.title}>
            Your next reply
          </Text>
          <Action title="Done" onPress={close} />
        </View>
        <FlatList
          contentContainerStyle={styles.page}
          keyboardShouldPersistTaps="handled"
          data={catalog?.models ?? []}
          keyExtractor={row => JSON.stringify([row.provider, row.id])}
          ListHeaderComponent={
            <View style={local.section}>
              <Text style={styles.subtitle}>
                Choose a model from your workspace. Local models run on a server
                connected to Radhouse. Cloud models send context to their
                provider.
              </Text>
              {error ? (
                <Text accessibilityRole="alert" style={styles.body}>
                  {error}
                </Text>
              ) : null}
              <Text accessibilityRole="header" style={styles.eyebrow}>
                MODEL
              </Text>
              <Choice
                label="Default model"
                selected={!selection}
                onPress={() => select(null)}
              />
            </View>
          }
          renderItem={({ item: row }) => (
            <Choice
              label={row.label + (row.available ? '' : ' · unavailable')}
              disabled={!row.available || loading}
              selected={row === model}
              onPress={() =>
                select({
                  provider: row.provider,
                  model: row.id,
                  thinking: 'default',
                })
              }
            />
          )}
          ListFooterComponent={
            <View style={local.section}>
              {selection && (
                <>
                  <Text accessibilityRole="header" style={styles.eyebrow}>
                    THINKING
                  </Text>
                  {thinkingChoices(model).map(effort => (
                    <Choice
                      key={effort}
                      label={effort === 'default' ? 'Default thinking' : effort}
                      selected={effort === selection.thinking}
                      onPress={() => select({ ...selection, thinking: effort })}
                    />
                  ))}
                </>
              )}
              <Action
                title={loading ? 'Checking models…' : 'Refresh models'}
                secondary
                disabled={loading}
                onPress={refresh}
              />
            </View>
          }
        />
      </SafeAreaView>
    </Modal>
  );
}
const local = StyleSheet.create({
  section: { gap: 18 },
  choice: {
    minHeight: 48,
    padding: 12,
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: 12,
  },
  selected: { borderColor: colors.ink, backgroundColor: colors.soft },
  disabled: { opacity: 0.5 },
});
