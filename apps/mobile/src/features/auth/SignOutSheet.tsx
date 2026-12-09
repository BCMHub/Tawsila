import { SymbolView } from 'expo-symbols';
import { useLayoutEffect, useRef, type ComponentRef } from 'react';
import { AccessibilityInfo, findNodeHandle, StyleSheet, Text, View } from 'react-native';
import { strings } from '../../strings';
import { radius, spacing, typography, useTheme } from '../../theme';
import { CtaBar, PlainButton, RequestButton, SheetFrame } from '../requests/RequestUi';
import { useAuth } from './AuthProvider';
export type SheetOwner = Parameters<ReturnType<typeof useAuth>['signOut']>[0];

export function SignOutSheet({ sheetOwner, onClose }:
  { sheetOwner: SheetOwner; onClose: (restoreFocus: boolean) => void }) {
  const theme = useTheme();
  const { signOut } = useAuth();
  const titleRef = useRef<ComponentRef<typeof Text>>(null);
  const active = useRef(false);
  const copy = strings.signOut;

  useLayoutEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);

  function confirm() {
    if (!active.current) return 'ignored';
    const result = signOut(sheetOwner);
    if (result === 'started') {
      active.current = false;
      onClose(false);
    }
    return result;
  }

  return <SheetFrame
    title={copy.title}
    subtitle={copy.subtitle}
    titleRef={titleRef}
    onShown={() => {
      if (!active.current || !titleRef.current) return;
      const tag = findNodeHandle(titleRef.current);
      if (tag != null) AccessibilityInfo.setAccessibilityFocus(tag);
    }}
    dismissDisabled={false}
    onDismiss={() => { active.current = false; onClose(true); }}
    testID="sign-out-sheet"
    footer={(dismiss, closing) => <CtaBar>
      <RequestButton label={copy.action} onPress={confirm} disabled={closing} testID="sign-out-confirm" />
      <PlainButton label={copy.cancel} disabled={closing} onPress={() => {
        active.current = false;
        dismiss();
      }} />
    </CtaBar>}
  >
    <View style={[styles.info, { backgroundColor: theme['brand/tint'] }]}>
      <SymbolView name={{ ios: 'info.circle', android: 'info', web: 'info' }} size={spacing['space/20']}
        tintColor={theme['brand/primary']} accessible={false} />
      <Text style={[typography.subheadline, styles.infoText, { color: theme['label/primary'] }]}>{copy.info}</Text>
    </View>
  </SheetFrame>;
}

const styles = StyleSheet.create({
  info: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: spacing['space/12'],
    padding: spacing['space/16'],
    borderRadius: radius['radius/16'],
  },
  infoText: { flex: 1 },
});
