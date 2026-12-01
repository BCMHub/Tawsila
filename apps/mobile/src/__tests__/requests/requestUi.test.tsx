import { expect, jest, test } from '@jest/globals';
import { fireEvent, render, screen } from '@testing-library/react-native';
import { Text } from 'react-native';
import { SafeAreaInsetsContext } from 'react-native-safe-area-context';
import { CtaBar, SheetFrame } from '../../features/requests/RequestUi';
import { RideSymbol } from '../../features/rides/RidePresentation';
import * as theme from '../../theme';

jest.mock('expo-image', () => ({ Image: 'Image' }));

// Use the library's JS padding implementation because Jest does not run native layout.
jest.mock('react-native-safe-area-context/lib/commonjs/SafeAreaView', () =>
  jest.requireActual('react-native-safe-area-context/lib/commonjs/SafeAreaView.web'),
);

test('SheetFrame adds the modal bottom inset to its footer padding', async () => {
  await render(
    <SafeAreaInsetsContext.Provider value={{ top: 0, right: 0, bottom: 0, left: 0 }}>
      <SheetFrame title="Cancel seat" testID="sheet" dismissDisabled={false} onDismiss={jest.fn()}
        footer={() => <CtaBar><Text>Keep my seat</Text></CtaBar>} />
    </SafeAreaInsetsContext.Provider>,
  );

  await fireEvent(screen.getByTestId('sheet'), 'insetsChange', {
    nativeEvent: {
      frame: { x: 0, y: 0, width: 390, height: 844 },
      insets: { top: 47, right: 0, bottom: 34, left: 0 },
    },
  });

  expect(screen.getByText('Keep my seat').parent).toHaveStyle({
    paddingBottom: 34,
    paddingTop: theme.spacing['space/12'],
  });
});

test('RideSymbol pin renders the Figma asset with the requested theme tint', async () => {
  const useTheme = jest.spyOn(theme, 'useTheme').mockReturnValue(theme.dark);
  try {
    const { container } = await render(<RideSymbol name="pin" size={12} color="label/secondary" />);
    const [image] = container.queryAll(node => node.type === 'Image');
    expect(image?.props).toMatchObject({
      source: require('../../../assets/icons/pin.png'),
      tintColor: theme.dark['label/secondary'],
      style: { width: 12, height: 12 },
      accessible: false,
    });
  } finally {
    useTheme.mockRestore();
  }
});
