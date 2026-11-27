import { expect, jest, test } from '@jest/globals';
import { render, screen } from '@testing-library/react-native';
import { StyleSheet, View } from 'react-native';
import { RequestDetailLayout } from '../../features/requests/RequestDetailScreen';
import { RequestSeatLayout } from '../../features/requests/RequestSeatForm';
import { DetailScreen } from '../../features/rides/RideDetail';
import { spacing } from '../../theme';

jest.mock('expo-router', () => ({}));

function FragmentBlocks() {
  return <>
    <View testID="first-block" />
    <View testID="second-block" />
  </>;
}

const children = <><FragmentBlocks /></>;
const onRefresh = () => {};

test.each([
  {
    name: 'request detail',
    layout: <RequestDetailLayout refreshing={false} onRefresh={onRefresh}>{children}</RequestDetailLayout>,
  },
  {
    name: 'request seat',
    layout: <RequestSeatLayout refreshing={false} refresh={onRefresh} onBack={() => {}}>{children}</RequestSeatLayout>,
  },
  {
    name: 'ride detail',
    layout: <DetailScreen title="Ride detail" refreshing={false} onRefresh={onRefresh}>{children}</DetailScreen>,
  },
])('$name places fragment blocks directly in a View with the content gap', async ({ layout }) => {
  await render(layout);

  const parent = screen.getByTestId('first-block').parent;
  expect(screen.getByTestId('second-block').parent).toBe(parent);
  expect(parent?.type).toBe('View');
  expect(StyleSheet.flatten(parent?.props.style)?.gap).toBe(spacing['space/16']);
});
