import { SymbolView } from 'expo-symbols';
import { Fragment, useMemo, useRef, type PropsWithChildren, type ReactNode } from 'react';
import { ActivityIndicator, Modal, PanResponder, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Icon } from '../../components/Icon';
import { strings } from '../../strings';
import { dark, radius, spacing, useTheme } from '../../theme';
import { RideDivider, RideSymbol } from '../rides/RidePresentation';
import { RideCard, RideSegments, RideText } from '../rides/RideScreen';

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

function ActionButton({ label, onPress, disabled = false, busy, testID, destructive, accessibilityLabel }:
  ButtonProps & { destructive?: boolean; accessibilityLabel?: string }) {
  const theme = useTheme();
  return <Pressable accessibilityRole="button" accessibilityLabel={accessibilityLabel} accessibilityState={{ disabled, busy }}
    disabled={disabled} onPress={onPress} testID={testID}
    style={[styles.button, {
      backgroundColor: destructive ? theme['system/red-tint'] : undefined,
      opacity: disabled ? 0.5 : 1,
    }]}>
    <RideText kind="headline" align="center" color={destructive ? 'system/red' : 'brand/primary'}>{label}</RideText>
  </Pressable>;
}

export function DestructiveButton(props: ButtonProps & { accessibilityLabel?: string }) {
  return <ActionButton {...props} destructive />;
}

export function PlainButton(props: ButtonProps) {
  return <ActionButton {...props} />;
}

export function RequestButton({ label, onPress, disabled = false, busy = false, variant = 'primary', small, hitSlop,
  testID, onBrand = false, accessibilityLabel = label, leadingIcon }:
  Omit<ButtonProps, 'onPress'> & {
    onPress?: () => void; variant?: 'primary' | 'outline'; small?: boolean; hitSlop?: number;
    onBrand?: boolean; accessibilityLabel?: string; leadingIcon?: ReactNode;
  }) {
  const theme = useTheme();
  const outline = variant === 'outline';
  const color = outline !== onBrand ? 'brand/primary' : 'brand/on-primary';
  return <Pressable accessibilityRole="button" accessibilityLabel={accessibilityLabel} accessibilityState={{ disabled, busy }}
    disabled={disabled} onPress={onPress} hitSlop={hitSlop} testID={testID}
    style={({ pressed }) => [styles.button, styles.filledButton, small && styles.smallButton, onBrand && styles.shrink, {
      backgroundColor: outline ? undefined : onBrand
        ? theme[pressed ? 'fill/secondary' : 'bg/elevated']
        : theme[pressed ? 'brand/primary-pressed' : 'brand/primary'],
      borderColor: theme[onBrand ? 'brand/on-primary' : 'brand/primary'],
      borderWidth: outline ? 1.5 : 0, opacity: disabled ? 0.5 : 1,
    }]}>
    {busy && <ActivityIndicator color={theme[color]} />}
    {leadingIcon}
    <View style={styles.shrink}>
      <RideText kind={small ? 'subheadlineSemibold' : 'headline'} align="center" color={color}>{label}</RideText>
    </View>
  </Pressable>;
}

const backSize = spacing['space/40'] + spacing['space/4'];

export function InlineRequestNav({ title, onBack }: { title: string; onBack: () => void }) {
  const theme = useTheme();
  return <View style={styles.nav}>
    <Pressable accessibilityRole="button" accessibilityLabel={strings.back} onPress={onBack}
      style={[styles.back, { backgroundColor: theme['bg/elevated'], borderColor: theme.separator }]}>
      <Icon name="back" size={spacing['space/20']} color={theme['label/primary']} />
    </Pressable>
    <View style={styles.flex}><RideText kind="headline" header align="center">{title}</RideText></View>
    <View style={{ width: backSize }} />
  </View>;
}

export function SectionCard({ title, children }: PropsWithChildren<{ title?: string }>) {
  return <RideCard>
    {title && <RideText kind="headline" header>{title}</RideText>}
    {children}
  </RideCard>;
}

export function PhoneVerifiedPill() {
  const theme = useTheme();
  return <View style={[styles.pill, { backgroundColor: theme['brand/tint'] }]}>
    <RideSymbol name="verified" size={spacing['space/12']} />
    <RideText kind="footnoteSemibold" color="brand/primary">{strings.rides.phoneVerified}</RideText>
  </View>;
}

export function RideStatusPill({ label, open, variant }: { label: string; open: boolean; variant?: 'pending' | 'elevated' }) {
  const theme = useTheme();
  const pending = variant === 'pending';
  const elevated = variant === 'elevated';
  const color = elevated || open ? 'brand/primary' : pending ? 'label/primary' : 'label/secondary';
  const background = elevated ? 'bg/elevated' : open ? 'brand/tint' : pending ? 'system/orange-tint' : 'fill/secondary';
  return <View style={[styles.pill, elevated && { paddingLeft: spacing['space/12'] }, { backgroundColor: theme[background] }]}>
    {!elevated && (open ? <SymbolView name={{ ios: 'checkmark.circle', android: 'check_circle', web: 'check_circle' }}
      size={14} tintColor={theme[color]} accessible={false} />
      : <View style={[styles.pillDot, { backgroundColor: theme[pending ? 'system/orange' : 'label/tertiary'] }]} />)}
    <View style={styles.shrink}><RideText kind="footnoteSemibold" color={color}>{label}</RideText></View>
  </View>;
}

export function PinBox({ title, caption, onEdit, editDisabled }: {
  title?: string; caption?: string; onEdit?: () => void; editDisabled?: boolean;
}) {
  const theme = useTheme();
  return <View style={[styles.pinBox, { backgroundColor: theme['fill/tertiary'] }]}>
    <RideSymbol name="pin" size={spacing['space/16'] + spacing['space/4'] / 2} />
    <View style={styles.flex}>
      {title && <RideText kind="subheadlineSemibold">{title}</RideText>}
      {caption && <RideText kind="footnote" muted>{caption}</RideText>}
    </View>
    {onEdit && <Pressable accessibilityRole="button" accessibilityLabel={strings.requests.edit}
      accessibilityState={{ disabled: editDisabled }} disabled={editDisabled} onPress={onEdit}
      hitSlop={spacing['space/8']} style={{ opacity: editDisabled ? 0.5 : 1 }}>
      <RideText kind="subheadlineSemibold" color="brand/primary">{strings.requests.edit}</RideText>
    </Pressable>}
  </View>;
}

export function NumberedStep({ number, title, body }: { number: number; title: string; body: string }) {
  const theme = useTheme();
  return <View style={styles.step}>
    <View style={[styles.stepNumber, { backgroundColor: theme['brand/tint'] }]}>
      <RideText kind="footnoteSemibold" color="brand/primary">{number}</RideText>
    </View>
    <View style={styles.flex}>
      <RideText kind="subheadlineSemibold">{title}</RideText>
      <RideText kind="footnote" muted>{body}</RideText>
    </View>
  </View>;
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
  filledButton: { flexDirection: 'row', alignItems: 'center', gap: spacing['space/8'], paddingVertical: spacing['space/8'] },
  smallButton: {
    minHeight: spacing['space/32'] + spacing['space/4'], alignSelf: 'flex-start',
    paddingHorizontal: spacing['space/16'], paddingVertical: spacing['space/4'],
  },
  shrink: { flexShrink: 1 },
  nav: {
    flexDirection: 'row', alignItems: 'center', minHeight: spacing['space/40'] + spacing['space/8'],
    paddingHorizontal: spacing['space/16'],
  },
  back: {
    height: backSize, width: backSize, borderRadius: radius['radius/full'], borderWidth: 1,
    alignItems: 'center', justifyContent: 'center',
  },
  pill: {
    minHeight: 26, borderRadius: radius['radius/full'], alignSelf: 'flex-start',
    flexDirection: 'row', alignItems: 'center', gap: spacing['space/4'],
    paddingLeft: spacing['space/8'], paddingRight: spacing['space/12'],
  },
  pillDot: { width: spacing['space/8'], height: spacing['space/8'], borderRadius: radius['radius/full'] },
  pinBox: {
    flexDirection: 'row', alignItems: 'center', gap: spacing['space/12'],
    padding: spacing['space/12'], borderRadius: radius['radius/16'],
  },
  step: { flexDirection: 'row', alignItems: 'flex-start', gap: spacing['space/12'] },
  stepNumber: {
    width: spacing['space/24'] + spacing['space/4'], height: spacing['space/24'] + spacing['space/4'],
    borderRadius: radius['radius/full'], alignItems: 'center', justifyContent: 'center',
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
