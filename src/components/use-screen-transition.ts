'use client';

import { usePathname } from 'next/navigation';
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';

// Ordem das telas nas abas do celular: ir para a direita entra pela direita, e vice-versa.
const TAB_ORDER = ['/inicio', '/ponto', '/espelho'];
const orderOf = (path: string) => {
  const i = TAB_ORDER.indexOf(path);
  return i === -1 ? TAB_ORDER.length : i;
};

/** Caminho de destino, se o clique for num link de tela do próprio site. */
function destinationOf(event: MouseEvent): string | null {
  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return null;
  const link = (event.target as Element | null)?.closest?.('a[href]') as HTMLAnchorElement | null;
  if (!link || link.target || link.hasAttribute('download') || link.origin !== window.location.origin) return null;
  // Downloads (/api) não trocam de tela, e "/" só redireciona.
  if (link.pathname.startsWith('/api/') || link.pathname === '/') return null;
  return link.pathname;
}

/**
 * Suaviza a troca de tela: anima a entrada do conteúdo quando a rota muda e informa, já no
 * toque, para onde a pessoa está indo (`pendingPath`), enquanto o servidor responde.
 */
export function useScreenTransition(contentRef: RefObject<HTMLElement | null>): { pendingPath: string | null } {
  const pathname = usePathname();
  const previous = useRef(pathname);
  const wentBack = useRef(false);
  const [pendingPath, setPendingPath] = useState<string | null>(null);

  useEffect(() => {
    const onClick = (event: MouseEvent) => {
      const destination = destinationOf(event);
      if (!destination) return;
      wentBack.current = false;
      // Tocar na tela atual desiste da troca que estava em andamento.
      setPendingPath(destination === window.location.pathname ? null : destination);
    };
    const onPopState = () => {
      wentBack.current = true;
    };
    document.addEventListener('click', onClick, true);
    window.addEventListener('popstate', onPopState);
    return () => {
      document.removeEventListener('click', onClick, true);
      window.removeEventListener('popstate', onPopState);
    };
  }, []);

  // Se a navegação não acontecer (rede caiu, clique cancelado), a tela não fica "carregando".
  useEffect(() => {
    if (!pendingPath) return;
    const id = setTimeout(() => setPendingPath(null), 10_000);
    return () => clearTimeout(id);
  }, [pendingPath]);

  useLayoutEffect(() => {
    const from = previous.current;
    if (from === pathname) return;
    previous.current = pathname;
    setPendingPath(null);
    const back = wentBack.current;
    wentBack.current = false;

    const content = contentRef.current;
    if (!content?.animate || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const phone = !window.matchMedia('(min-width: 64rem)').matches;
    const forward = orderOf(pathname) === orderOf(from) ? !back : orderOf(pathname) > orderOf(from);
    const start = phone ? `translate3d(${forward ? 28 : -28}px, 0, 0)` : 'translate3d(0, 8px, 0)';
    // Sem `fill`: ao terminar não sobra transform, que prenderia os diálogos fixos da página.
    const animation = content.animate(
      [
        { opacity: 0, transform: start },
        { opacity: 1, transform: 'none' },
      ],
      { duration: phone ? 260 : 200, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' },
    );
    return () => animation.cancel();
  }, [pathname, contentRef]);

  return { pendingPath };
}
