'use client';

import { useEffect } from 'react';
import { isNativeApp } from './use-native-app';

type SystemBarsPlugin = { setStyle(options: { style: 'LIGHT' | 'DARK'; bar: string }): Promise<void> };
type NativeWindow = Window & { Capacitor?: { getPlatform?: () => string; Plugins?: { SystemBars?: SystemBarsPlugin } } };

/** No app Android, o gesto de início fica sobre fundo claro e precisa de ícones escuros. */
export function NativeBars() {
  useEffect(() => {
    if (!isNativeApp()) return;
    const cap = (window as NativeWindow).Capacitor;
    if (cap?.getPlatform?.() !== 'android') return;
    cap.Plugins?.SystemBars?.setStyle({ style: 'LIGHT', bar: 'NavigationBar' }).catch(() => {});
  }, []);
  return null;
}
