import { SymbolView } from 'expo-symbols';
import { createContext, Fragment, useCallback, useContext, useEffect, useEffectEvent, useMemo, useState, type PropsWithChildren, type ReactNode } from 'react';
import { ActivityIndicator, Animated, Modal, PanResponder, Platform, Pressable, ScrollView, StyleSheet, useWindowDimensions, View } from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { Icon } from '../../components/Icon';
import { strings } from '../../strings';
import { dark, radius, spacing, useTheme } from '../../theme';
import { RideSymbol } from '../rides/RidePresentation';
import { RideCard, RideSegments, RideText } from '../rides/RideScreen';

const actionHeight = spacing['space/40'] + spacing['space/12'];
const SheetSurface = createContext<'bg/base' | 'bg/elevated'>('bg/base');

export function CtaBar({ children }: PropsWithChildren) {
  const theme = useTheme();
  const surface = useContext(SheetSurface);
  return <SafeAreaView edges={['bottom']} style={[styles.ctaBar, { backgroundColor: theme[surface] }]}>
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

function ActionButton({ label, onPress, disabled = false, busy, testID, destructive, outlined, accessibilityLabel }:
  ButtonProps & { destructive?: boolean; outlined?: boolean; accessibilityLabel?: string }) {
  const theme = useTheme();
  return <Pressable accessibilityRole="button" accessibilityLabel={accessibilityLabel} accessibilityState={{ disabled, busy }}
    disabled={disabled} onPress={onPress} testID={testID}
    style={[styles.button, {
      backgroundColor: destructive ? theme['system/red-tint'] : undefined,
      opacity: disabled ? 0.5 : 1,
    }, outlined && { borderWidth: 1, borderColor: theme['brand/primary'] }]}>
    <RideText kind="headline" align="center" color={destructive ? 'system/red' : 'brand/primary'}>{label}</RideText>
  </Pressable>;
}

export function DestructiveButton(props: ButtonProps & { accessibilityLabel?: string }) {
  return <ActionButton {...props} destructive />;
}

export function PlainButton(props: ButtonProps & { outlined?: boolean }) {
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
  return <View style={[styles.pinBox, { backgroundColor: theme[theme === dark ? 'bg/elevated-2' : 'fill/tertiary'] }]}>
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

const scrimOpacity = 0.4;
const nativeDriver = Platform.OS !== 'web';
const sheetEntrance = { duration: 240, useNativeDriver: nativeDriver };
const sheetExit = { duration: 200, useNativeDriver: nativeDriver };

export function SheetFrame({ title, subtitle, headerAction, footer, dismissDisabled, onDismiss, testID, children }:
  PropsWithChildren<{
    title: string;
    subtitle?: string;
    headerAction?: (dismiss: () => void, closing: boolean) => ReactNode;
    footer: (dismiss: () => void, closing: boolean) => ReactNode;
    dismissDisabled: boolean;
    onDismiss: () => void;
    testID: string;
  }>) {
  const theme = useTheme();
  const surface = theme === dark ? 'bg/elevated' : 'bg/base';
  const { height } = useWindowDimensions();
  const [translateY] = useState(() => new Animated.Value(height));
  const [opacity] = useState(() => new Animated.Value(0));
  const [closing, setClosing] = useState(false);
  const finishDismiss = useEffectEvent(onDismiss);

  useEffect(() => () => {
    translateY.stopAnimation();
    opacity.stopAnimation();
  }, [translateY, opacity]);

  function enter() {
    if (closing) return;
    Animated.timing(translateY, { ...sheetEntrance, toValue: 0 }).start();
    Animated.timing(opacity, { ...sheetEntrance, toValue: scrimOpacity }).start();
  }

  const dismiss = useCallback(() => {
    if (!dismissDisabled) setClosing(true);
  }, [dismissDisabled]);

  useEffect(() => {
    if (!closing) return;
    const exit = Animated.parallel([
      Animated.timing(translateY, { ...sheetExit, toValue: height }),
      Animated.timing(opacity, { ...sheetExit, toValue: 0 }),
    ]);
    exit.start(({ finished }) => {
      if (finished) finishDismiss();
    });
    return () => exit.stop();
  }, [closing, height, opacity, translateY]);

  const springBack = useCallback(() => {
    if (closing) return;
    Animated.spring(translateY, {
      toValue: 0, overshootClamping: true, useNativeDriver: nativeDriver,
    }).start();
  }, [closing, translateY]);

  const dismissPan = useMemo(() => PanResponder.create({
    onStartShouldSetPanResponder: (_, { numberActiveTouches }) =>
      !dismissDisabled && !closing && numberActiveTouches === 1,
    onMoveShouldSetPanResponder: (_, { dx, dy, numberActiveTouches }) =>
      !dismissDisabled && !closing && numberActiveTouches === 1
      && dy > spacing['space/12'] && dy > Math.abs(dx),
    onPanResponderGrant: () => translateY.stopAnimation(),
    onPanResponderMove: (_, { dy }) => {
      if (!dismissDisabled && !closing) translateY.setValue(Math.max(0, dy));
    },
    onPanResponderRelease: (_, { dx, dy }) => {
      if (!dismissDisabled && dy >= spacing['space/40'] && dy > Math.abs(dx)) dismiss();
      else springBack();
    },
    onPanResponderTerminate: springBack,
  }), [closing, dismiss, dismissDisabled, springBack, translateY]);

  const heading = <>
    <RideText kind="title2" header>{title}</RideText>
    {subtitle && <RideText kind="subheadline" muted>{subtitle}</RideText>}
  </>;

  return <Modal transparent animationType="none" presentationStyle="overFullScreen" onShow={enter} onRequestClose={dismiss}>
    <SafeAreaProvider style={styles.overlay}>
      <Animated.View style={[StyleSheet.absoluteFill, { backgroundColor: theme['overlay/scrim'], opacity }]}>
        <Pressable testID={`${testID}-scrim`} accessible={false} focusable={false} importantForAccessibility="no"
          disabled={dismissDisabled || closing} onPress={dismiss} style={StyleSheet.absoluteFill} />
      </Animated.View>
      <Animated.View testID={testID} accessibilityViewIsModal
        style={[styles.sheet, {
          backgroundColor: theme[surface], transform: [{ translateY }], pointerEvents: closing ? 'none' : 'auto',
        }]}>
        <SheetSurface.Provider value={surface}>
          <View testID={`${testID}-gesture`} {...dismissPan.panHandlers}>
            <View style={styles.handleRow}>
              <View testID={`${testID}-handle`} style={[styles.handle, { backgroundColor: theme['label/quaternary'] }]} />
            </View>
            <View style={[styles.header, headerAction && styles.headerWithAction]}>
              {headerAction ? <>
                <View style={styles.headerCopy}>{heading}</View>
                {headerAction(dismiss, closing)}
              </> : heading}
            </View>
          </View>
          <ScrollView bounces={false} overScrollMode="never" style={styles.scroll}>
            <View style={styles.body}>{children}</View>
          </ScrollView>
          {footer(dismiss, closing)}
        </SheetSurface.Provider>
      </Animated.View>
    </SafeAreaProvider>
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
  const sheetSurface = useContext(SheetSurface);
  const raised = sheetSurface === 'bg/elevated';
  return <View style={[styles.card, { backgroundColor: theme[raised ? 'bg/elevated-2' : 'bg/elevated'] }]}>
    {options.map(({ value, label }, index) => {
      const checked = isChecked(value);
      return <Fragment key={value}>
        {index > 0 && <View style={{
          height: StyleSheet.hairlineWidth, backgroundColor: theme[raised ? 'label/tertiary' : 'separator'],
        }} />}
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
  headerWithAction: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  headerCopy: { flex: 1, gap: spacing['space/4'] },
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
