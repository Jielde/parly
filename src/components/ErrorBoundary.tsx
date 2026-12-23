import React from 'react';
import { StyleSheet, View } from 'react-native';
import { deviceLocale, resolveUiLanguage, uiStrings, type UiStrings } from '../i18n/ui';
import { useSettingsStore } from '../store/settingsStore';
import { Text, color, space } from '../ui';

interface Props {
  readonly children: React.ReactNode;
}

interface State {
  readonly hasError: boolean;
  readonly error: Error | null;
}

/**
 * The crash screen's words, in the app language. Read straight from the
 * store — a class component has no hooks — and guarded: this runs because
 * something already broke, and the screen that says so must not be the next
 * thing to break. English if the language cannot be worked out.
 */
function crashStrings(): UiStrings['crash'] {
  try {
    const choice = useSettingsStore.getState().appLanguage;
    return uiStrings(resolveUiLanguage(choice, deviceLocale())).crash;
  } catch {
    return uiStrings('en').crash;
  }
}

export class ErrorBoundary extends React.Component<Props, State> {
  constructor(props: Props) {
    super(props);
    this.state = { hasError: false, error: null };
  }

  static getDerivedStateFromError(error: Error): State {
    return { hasError: true, error };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    console.error('[ErrorBoundary]', error, info.componentStack);
  }

  render(): React.ReactNode {
    if (this.state.hasError) {
      const copy = crashStrings();
      const detail = this.state.error?.message;
      return (
        <View style={styles.root}>
          <Text variant="serifHero" tone="fg" style={styles.title}>
            {copy.title}
          </Text>
          <Text variant="body" tone="fgMuted" style={styles.message}>
            {copy.restart}
          </Text>
          {/* The technical message, as it came: small print for whoever is
              asked to look into it, not something to translate. */}
          {detail ? (
            <Text variant="bodySmall" tone="fgFaint" selectable style={styles.hint}>
              {detail}
            </Text>
          ) : null}
        </View>
      );
    }
    return this.props.children;
  }
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: color.bg,
    alignItems: 'center',
    justifyContent: 'center',
    padding: space.xxl,
  },
  title: {
    marginBottom: space.md,
    textAlign: 'center',
  },
  message: {
    marginBottom: space.lg,
    textAlign: 'center',
  },
  hint: {
    textAlign: 'center',
  },
});
