import type { CapacitorConfig } from '@capacitor/cli';
import { resolveServerUrl } from './scripts/server-url.mjs';

// O Neuro Ponto é renderizado no servidor (sessão em cookie, CSP com nonce), então o app
// carrega o próprio site. `www/` só contém a tela mostrada quando não há conexão.
const serverUrl = resolveServerUrl();

const config: CapacitorConfig = {
  appId: 'br.com.neuroponto.app',
  appName: 'Neuro Ponto',
  webDir: 'www',
  backgroundColor: '#f2f5fb',
  zoomEnabled: true,
  // O site vai até a borda e reserva o espaço do relógio e do notch com env(safe-area-inset-*).
  ios: { contentInset: 'never' },
  server: {
    url: serverUrl.origin,
    cleartext: serverUrl.protocol === 'http:',
    errorPath: 'error.html',
  },
  plugins: {
    // A abertura é a tela animada (resources/splash.html), que cada app mostra por conta própria.
    SplashScreen: { launchShowDuration: 0 },
    // DARK = ícones claros, porque o topo do site é azul.
    SystemBars: { insetsHandling: 'native', initialViewportFitValueHint: 'cover', style: 'DARK' },
  },
};

export default config;
