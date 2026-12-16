import { NextResponse } from 'next/server';
import QRCode from 'qrcode';
import { TotemServiceError, getLiveTotemQr } from '@/infrastructure/repositories/totem-repository';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const rawDeviceKey = request.headers.get('x-totem-device-key')?.trim() ?? '';
  if (rawDeviceKey.length < 16) {
    return NextResponse.json(
      { code: 'TOTEM_KEY_REQUIRED', message: 'Cabeçalho X-Totem-Device-Key obrigatório.' },
      { status: 401, headers: { 'Cache-Control': 'no-store' } },
    );
  }

  try {
    const qr = await getLiveTotemQr(rawDeviceKey);
    const qrDataUrl = await QRCode.toDataURL(qr.qrPayload, {
      width: 280,
      margin: 2,
      errorCorrectionLevel: 'M',
      color: { dark: '#0f172a', light: '#ffffff' },
    });
    return NextResponse.json(
      { ...qr, qrDataUrl },
      {
        status: 200,
        headers: { 'Cache-Control': 'no-store, max-age=0' },
      },
    );
  } catch (err) {
    if (err instanceof TotemServiceError) {
      return NextResponse.json(
        { code: err.code, message: err.message },
        { status: err.status, headers: { 'Cache-Control': 'no-store' } },
      );
    }
    return NextResponse.json(
      { code: 'TOTEM_QR_ERROR', message: 'Erro ao gerar código QR do Totem.' },
      { status: 500, headers: { 'Cache-Control': 'no-store' } },
    );
  }
}
