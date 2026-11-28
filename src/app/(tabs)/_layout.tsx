import Ionicons from '@expo/vector-icons/Ionicons';
import { Tabs } from 'expo-router/tabs';
import { useSQLiteContext } from 'expo-sqlite';
import { useEffect, type ComponentProps } from 'react';
import { autoBackupIfDue } from '../../lib/backup';
import type { ColorValue } from 'react-native';
import { View } from 'react-native';
import { AddButton } from '../../components/AddButton';
import { theme } from '../../lib/theme';

type Icon = ComponentProps<typeof Ionicons>['name'];

const tab = (title: string, icon: Icon, activeIcon: Icon) => ({
  title,
  tabBarIcon: ({ color, focused, size }: { color: ColorValue; focused: boolean; size: number }) => (
    <Ionicons name={focused ? activeIcon : icon} color={typeof color === 'string' ? color : theme.accent} size={size} />
  ),
});

export default function TabsLayout() {
  const db = useSQLiteContext();
  useEffect(() => {
    autoBackupIfDue(db); // once a day, if a backup folder is set
  }, [db]);
  return (
    <View style={{ flex: 1 }}>
    <Tabs
      screenOptions={{
        headerShown: false,
        tabBarActiveTintColor: theme.accent,
        tabBarInactiveTintColor: theme.inkFaint,
        tabBarStyle: { backgroundColor: theme.card, borderTopColor: theme.border },
        tabBarLabelStyle: { fontWeight: '700' },
        sceneStyle: { backgroundColor: theme.bg },
      }}
    >
      <Tabs.Screen name="index" options={tab('Overview', 'home-outline', 'home')} />
      <Tabs.Screen name="categories" options={tab('Categories', 'pie-chart-outline', 'pie-chart')} />
      <Tabs.Screen name="items" options={tab('Items', 'basket-outline', 'basket')} />
      <Tabs.Screen name="receipts" options={tab('Receipts', 'receipt-outline', 'receipt')} />
      <Tabs.Screen name="settings" options={tab('Settings', 'settings-outline', 'settings')} />
    </Tabs>
    <AddButton />
    </View>
  );
}
