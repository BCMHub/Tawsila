import { SymbolView } from 'expo-symbols';
import { Fragment, useMemo, useRef, type PropsWithChildren, type ReactNode } from 'react';
import { Modal, PanResponder, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { dark, radius, spacing, useTheme } from '../../theme';
import { RideDivider, RideSymbol } from '../rides/RidePresentation';
import { RideSegments, RideText } from '../rides/RideScreen';

const actionHeight = spacing['space/40'] + spacing['space/12'];

export function CtaBar({ children }: PropsWithChildren) {
  const theme = useTheme();
  return <SafeAreaView edges={['bottom']} style={[styles.ctaBar, { backgroundColor: theme['bg/base'] }]}>
    {children}
  </SafeAreaView>;
}

type ButtonProps = {
  label: string;
  onPress: () => void;
  disabled?: boolean;
  busy?: boolean;
  testID?: string;
};

function ActionButton({ label, onPress, disabled = false, busy, testID, destructive }:
  ButtonProps & { destructive?: boolean }) {
  const theme = useTheme();
  return <Pressable accessibilityRole="button" accessibilityState={{ disabled, busy }}
    disabled={disabled} onPress={onPress} testID={testID}
    style={[styles.button, {
      backgroundColor: destructive ? theme['system/red-tint'] : undefined,
      opacity: disabled ? 0.5 : 1,
    }]}>
    <RideText kind="headline" align="center" color={destructive ? 'system/red' : 'brand/primary'}>{label}</RideText>
  </Pressable>;
}

export function DestructiveButton(props: ButtonProps) {
  return <ActionButton {...props} destructive />;
}

export function PlainButton(props: ButtonProps) {
  return <ActionButton {...props} />;
}

export function SheetFrame({ title, subtitle, headerAction, footer, dismissDisabled, onDismiss, testID, children }:
  PropsWithChildren<{
    title: string;
    subtitle?: string;
    headerAction?: ReactNode;
    footer: ReactNode;
    dismissDisabled: boolean;
    onDismiss: () => void;
    testID: string;
  }>) {
  const theme = useTheme();
  const scrollOffset = useRef(0);
  const startedInScrolledContent = useRef(false);
  // eslint-disable-next-line react-hooks/refs -- PanResponder stores callbacks to invoke on touch events.
  const dismissPan = useMemo(() => PanResponder.create({
    onMoveShouldSetPanResponderCapture: (_, { dx, dy, numberActiveTouches }) =>
      !dismissDisabled && !startedInScrolledContent.current && numberActiveTouches === 1
      && dy > spacing['space/12'] && dy > Math.abs(dx),
    onPanResponderRelease: (_, { dx, dy }) => {
      if (!dismissDisabled && dy >= spacing['space/40'] && dy > Math.abs(dx)) onDismiss();
    },
  }), [dismissDisabled, onDismiss]);

  return <Modal transparent animationType="slide" presentationStyle="overFullScreen" onRequestClose={onDismiss}>
    <View style={styles.overlay}>
      <Pressable testID={`${testID}-scrim`} accessible={false} focusable={false} importantForAccessibility="no"
        disabled={dismissDisabled} onPress={onDismiss}
        style={[StyleSheet.absoluteFill, { backgroundColor: theme['overlay/scrim'], opacity: 0.4 }]} />
      <View testID={testID} accessibilityViewIsModal
        style={[styles.sheet, { backgroundColor: theme[theme === dark ? 'bg/elevated' : 'bg/base'] }]}
        {...dismissPan.panHandlers}
        onStartShouldSetResponderCapture={event => {
          startedInScrolledContent.current = false;
          return dismissPan.panHandlers.onStartShouldSetResponderCapture(event);
        }}>
        <View style={styles.handleRow}>
          <View testID={`${testID}-handle`} style={[styles.handle, { backgroundColor: theme['label/quaternary'] }]} />
        </View>
        <View style={styles.header}>
          <View style={styles.titleRow}>
            <View style={styles.flex}><RideText kind="title2" header>{title}</RideText></View>
            {headerAction}
          </View>
          {subtitle && <RideText kind="subheadline" muted>{subtitle}</RideText>}
        </View>
        <ScrollView bounces={false} overScrollMode="never" style={styles.scroll} scrollEventThrottle={16}
          onScroll={event => { scrollOffset.current = event.nativeEvent.contentOffset.y; }}>
          <View style={styles.body} onStartShouldSetResponderCapture={() => {
            // A drag that started in a scrolled list can return to the top without dismissing.
            startedInScrolledContent.current = scrollOffset.current > 0;
            return false;
          }}>
            {children}
          </View>
        </ScrollView>
        {footer}
      </View>
    </View>
  </Modal>;
}

type Option<T extends string> = { value: T; label: string; accessibilityLabel?: string };

export function SegmentedControl<T extends string>({ options, value, disabled, onChange, testID }:
  { options: readonly Option<T>[]; value?: T; disabled: boolean; onChange: (value: T) => void; testID?: string }) {
  const theme = useTheme();
  return <View testID={testID}>
    <RideSegments>
      {options.map(option => {
        const selected = option.value === value;
        return <Pressable key={option.value} accessibilityRole="button" accessibilityLabel={option.accessibilityLabel ?? option.label}
          accessibilityHint={option.accessibilityLabel ? option.label : undefined}
          accessibilityState={{ selected, disabled }} disabled={disabled} onPress={() => onChange(option.value)}
          style={[styles.segment, {
            backgroundColor: selected ? theme['bg/elevated'] : undefined,
            opacity: disabled ? 0.5 : 1,
          }]}>
          <RideText kind={selected ? 'footnoteSemibold' : 'footnote'} muted={!selected} align="center">
            {option.label}
          </RideText>
        </Pressable>;
      })}
    </RideSegments>
  </View>;
}

export function CapsLabel({ children }: PropsWithChildren) {
  return <View style={styles.capsLabel}><RideText kind="footnoteSemibold" muted header>{children}</RideText></View>;
}

export function ChoiceListCard<T extends string>({ options, isChecked, onChange, role = 'radio' }:
  { options: readonly Option<T>[]; isChecked: (value: T) => boolean; onChange: (value: T) => void; role?: 'radio' | 'checkbox' }) {
  const theme = useTheme();
  return <View style={[styles.card, { backgroundColor: theme['bg/elevated'] }]}>
    {options.map(({ value, label }, index) => {
      const checked = isChecked(value);
      return <Fragment key={value}>
        {index > 0 && <RideDivider />}
        <Pressable accessibilityRole={role} accessibilityLabel={label}
          accessibilityState={role === 'radio' ? { checked, selected: checked } : { checked, disabled: false }}
          onPress={() => onChange(value)} style={styles.choiceRow}>
          <View style={styles.flex}><RideText>{label}</RideText></View>
          <View style={[styles.indicator, {
            borderColor: theme[checked ? 'brand/primary' : 'label/quaternary'],
            backgroundColor: checked ? theme['brand/primary'] : undefined,
          }]}>
            {checked && <RideSymbol name="check" size={14} color="brand/on-primary" />}
          </View>
        </Pressable>
      </Fragment>;
    })}
  </View>;
}

export function SheetNote({ text, warning = false }: { text: string; warning?: boolean }) {
  const theme = useTheme();
  return <View style={[styles.note, { backgroundColor: theme[warning ? 'system/orange-tint' : 'brand/tint'] }]}>
    <SymbolView name={warning
      ? { ios: 'exclamationmark.triangle', android: 'warning', web: 'warning' }
      : { ios: 'checkmark.circle', android: 'check_circle', web: 'check_circle' }}
      tintColor={theme[warning ? 'system/orange' : 'brand/primary']} size={spacing['space/20']} accessible={false} />
    <View style={styles.flex}><RideText kind="subheadline">{text}</RideText></View>
  </View>;
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  overlay: { flex: 1, justifyContent: 'flex-end' },
  sheet: {
    maxHeight: '88%', overflow: 'hidden', paddingTop: spacing['space/8'],
    borderTopLeftRadius: radius['radius/28'], borderTopRightRadius: radius['radius/28'],
  },
  handleRow: { alignItems: 'center', justifyContent: 'center', height: spacing['space/20'] },
  handle: { width: spacing['space/32'] + spacing['space/4'], height: 5, borderRadius: radius['radius/full'] },
  header: {
    paddingHorizontal: spacing['space/20'], paddingTop: spacing['space/4'], paddingBottom: spacing['space/8'],
    gap: spacing['space/4'],
  },
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: spacing['space/8'] },
  scroll: { flexGrow: 0, flexShrink: 1 },
  body: {
    paddingHorizontal: spacing['space/16'], paddingTop: spacing['space/4'], paddingBottom: spacing['space/8'],
    gap: spacing['space/16'],
  },
  ctaBar: { paddingTop: spacing['space/12'], paddingHorizontal: spacing['space/16'], gap: spacing['space/12'] },
  button: {
    minHeight: actionHeight, borderRadius: radius['radius/full'], paddingHorizontal: spacing['space/24'],
    justifyContent: 'center',
  },
  capsLabel: { paddingLeft: spacing['space/4'] },
  segment: {
    flex: 1, minHeight: spacing['space/32'], borderRadius: radius['radius/full'], justifyContent: 'center',
    paddingHorizontal: spacing['space/4'], paddingVertical: spacing['space/4'],
  },
  card: {
    paddingVertical: spacing['space/4'], paddingHorizontal: spacing['space/16'], borderRadius: radius['radius/20'],
  },
  choiceRow: {
    flexDirection: 'row', alignItems: 'center', gap: spacing['space/12'], minHeight: actionHeight,
    paddingVertical: spacing['space/4'],
  },
  indicator: {
    width: spacing['space/24'], height: spacing['space/24'], borderRadius: radius['radius/full'],
    borderWidth: 2, alignItems: 'center', justifyContent: 'center',
  },
  note: {
    flexDirection: 'row', alignItems: 'flex-start', gap: spacing['space/12'], padding: spacing['space/16'],
    borderRadius: radius['radius/16'],
  },
});
