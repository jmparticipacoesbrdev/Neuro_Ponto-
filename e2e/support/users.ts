import path from 'node:path';

export const PASSWORD = 'NeuroPonto123!';

export const USERS = {
  hr: { email: 'rh@neuroponto.local', storage: path.resolve(__dirname, '../.auth/hr.json') },
  joao: { email: 'joao@neuroponto.local', storage: path.resolve(__dirname, '../.auth/joao.json') },
  maria: { email: 'maria@neuroponto.local', storage: path.resolve(__dirname, '../.auth/maria.json') },
} as const;

export const CPF = {
  joao: '11144477735',
  maria: '52998224725',
  carlos: '12345678909',
} as const;

// Matriz Paulista (STRICT, raio 150m) e um ponto ~2km fora da cerca
export const GEO = {
  matriz: { latitude: -23.561414, longitude: -46.655881, accuracy: 10 },
  foraDaCerca: { latitude: -23.58, longitude: -46.64, accuracy: 10 },
} as const;
