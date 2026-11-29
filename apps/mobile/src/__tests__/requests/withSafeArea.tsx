import type { PropsWithChildren } from 'react';
import { SafeAreaInsetsContext } from 'react-native-safe-area-context';

// Component tests render without the app's root safe-area provider.
const insets = { top: 0, right: 0, bottom: 0, left: 0 };

export function WithSafeArea({ children }: PropsWithChildren) {
  return <SafeAreaInsetsContext.Provider value={insets}>{children}</SafeAreaInsetsContext.Provider>;
}
