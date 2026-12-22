'use client';

import { useSyncExternalStore } from 'react';

type CapacitorWindow = Window & { Capacitor?: { isNativePlatform?: () => boolean } };

// O app Android/iOS (mobile/) abre este mesmo site; o Capacitor injeta window.Capacitor nele.
export function isNativeApp(): boolean {
  return typeof window !== 'undefined' && (window as CapacitorWindow).Capacitor?.isNativePlatform?.() === true;
}

const subscribe = () => () => {};

// No servidor e na hidratação vale false; no app, passa a true logo em seguida.
export function useNativeApp(): boolean {
  return useSyncExternalStore(subscribe, isNativeApp, () => false);
}
