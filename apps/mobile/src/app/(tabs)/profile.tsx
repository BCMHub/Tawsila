import { SymbolView } from 'expo-symbols';
import { useEffect, useRef, useState, type ComponentRef } from 'react';
import { AccessibilityInfo, findNodeHandle, Pressable, StyleSheet, Text, View } from 'react-native';
import { TabScreen } from '../../components/TabScreen';
import { useAuth } from '../../features/auth/AuthProvider';
import { SignOutSheet, type SheetOwner } from '../../features/auth/SignOutSheet';
import { CarEntryPoints } from '../../features/verification/CarEntryPoints';
import { getHost } from '../../lib/supabase';
import { strings } from '../../strings';
import { radius, spacing, typography, useTheme } from '../../theme';

export default function Screen() {
  const theme = useTheme();
  const { state } = useAuth();
  const host = state === 'ready_to_browse' ? getHost() : null;
  const owner = host?.ownerHandle();
  const [sheetOwner, setSheetOwner] = useState<SheetOwner | null>(null);
  const rowRef = useRef<ComponentRef<typeof View>>(null);
  const returnFocusTo = useRef<SheetOwner | null>(null);
  const copy = strings.signOut;

  function openSheet() {
    if (!owner || !host || !rowRef.current || getHost() !== host
      || host.snapshot().state !== 'signedIn' || !host.isOwner(owner)) return;
    returnFocusTo.current = null;
    setSheetOwner(owner);
  }

  useEffect(() => {
    if (sheetOwner || !host || !returnFocusTo.current) return;
    const frame = requestAnimationFrame(() => {
      const dismissedOwner = returnFocusTo.current;
      returnFocusTo.current = null;
      if (!dismissedOwner || !rowRef.current || getHost() !== host
        || host.snapshot().state !== 'signedIn' || !host.isOwner(dismissedOwner)) return;
      const tag = findNodeHandle(rowRef.current);
      if (tag != null) AccessibilityInfo.setAccessibilityFocus(tag);
    });
    return () => cancelAnimationFrame(frame);
  }, [host, sheetOwner]);

  return <TabScreen title={strings.tabs[3]} profile>
    <CarEntryPoints profile />
    {owner && <Pressable
      ref={rowRef}
      testID="profile-sign-out"
      accessibilityRole="button"
      accessibilityLabel={copy.action}
      accessibilityHint={copy.hint}
      onPress={openSheet}
      style={({ pressed }) => [styles.row, {
        backgroundColor: theme[pressed ? 'fill/secondary' : 'bg/elevated'],
      }]}
    >
      <View style={[styles.icon, { backgroundColor: theme['brand/tint'] }]}>
        <SymbolView name={{ ios: 'rectangle.portrait.and.arrow.right', android: 'logout', web: 'logout' }}
          size={spacing['space/20']} tintColor={theme['brand/primary']} accessible={false} />
      </View>
      <Text style={[typography.body, styles.label, { color: theme['label/primary'] }]}>{copy.action}</Text>
    </Pressable>}
    {sheetOwner && <SignOutSheet sheetOwner={sheetOwner} onClose={restoreFocus => {
      if (restoreFocus) returnFocusTo.current = sheetOwner;
      setSheetOwner(null);
    }} />}
  </TabScreen>;
}

const styles = StyleSheet.create({
  row: {
    minHeight: spacing['space/40'] + spacing['space/12'],
    flexDirection: 'row',
    alignItems: 'center',
    marginHorizontal: spacing['space/16'],
    paddingHorizontal: spacing['space/16'],
    paddingVertical: spacing['space/8'],
    gap: spacing['space/12'],
    borderRadius: radius['radius/20'],
  },
  icon: {
    width: spacing['space/32'],
    height: spacing['space/32'],
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radius['radius/12'],
  },
  label: { flexShrink: 1 },
});
