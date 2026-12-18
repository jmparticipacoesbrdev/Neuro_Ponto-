import { createServerClient } from '@supabase/ssr';
import { NextResponse, type NextRequest } from 'next/server';
import { isSecureRequest } from '@/lib/cookie-security';
import type { Database } from './database.types';

// requestHeaders: cabeçalhos repassados ao render (ex.: CSP com nonce); preservados
// também quando o Supabase reescreve a resposta para renovar cookies de sessão.
export async function updateSession(request: NextRequest, requestHeaders?: Headers) {
  const next = () =>
    NextResponse.next({ request: requestHeaders ? { headers: requestHeaders } : request });
  let supabaseResponse = next();

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !anonKey) {
    return supabaseResponse;
  }

  const supabase = createServerClient<Database>(url, anonKey, {
    // A02-06: cookie de sessão com Secure quando a requisição chega por https.
    cookieOptions: { secure: isSecureRequest(request.headers, request.nextUrl.protocol) },
    cookies: {
      getAll() {
        return request.cookies.getAll();
      },
      setAll(cookiesToSet) {
        for (const { name, value } of cookiesToSet) {
          request.cookies.set(name, value);
        }
        if (requestHeaders) {
          // O render lê os cookies do cabeçalho repassado: sincroniza com os renovados
          requestHeaders.set('cookie', request.cookies.toString());
        }
        supabaseResponse = next();
        for (const { name, value, options } of cookiesToSet) {
          supabaseResponse.cookies.set(name, value, options);
        }
      },
    },
  });

  await supabase.auth.getUser();
  return supabaseResponse;
}
