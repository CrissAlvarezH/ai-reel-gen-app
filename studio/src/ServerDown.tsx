import {useEffect, useRef, useState} from 'react';
import {RotateCw, ServerOff} from 'lucide-react';
import {Button} from '@/components/ui/button';
import {desktop} from './api';

// When the page loses the studio's server (it crashed, or its process was closed), every request fails with a
// bare "Failed to fetch". This says so over the whole app, with a button to start it again in the desktop app
// (desktop/main.ts restartServer); in a browser, how to start it. Watched through the server's websocket: a
// drop that lasts more than a few seconds counts (a quick restart doesn't flash it). When the server answers
// again, the page reloads, so nothing stays showing the errors of the outage.
const GRACE = 4000;
const RETRY = 2000;

export function ServerDown() {
  const [down, setDown] = useState(false);
  const [restarting, setRestarting] = useState(false);
  const [error, setError] = useState('');
  const retryNow = useRef<() => void>(() => {});

  useEffect(() => {
    let ws: WebSocket | null = null;
    let timer: number | undefined;
    let grace: number | undefined;
    let closed = false;
    let wasDown = false;
    const connect = () => {
      clearTimeout(timer);
      ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
      ws.onopen = () => {
        clearTimeout(grace);
        grace = undefined;
        if (wasDown) location.reload();
      };
      ws.onclose = () => {
        if (closed) return;
        grace ??= window.setTimeout(() => {
          wasDown = true;
          setDown(true);
        }, GRACE);
        timer = window.setTimeout(connect, RETRY);
      };
    };
    retryNow.current = () => {
      if (ws?.readyState === WebSocket.CONNECTING) return;
      connect();
    };
    connect();
    return () => {
      closed = true;
      clearTimeout(timer);
      clearTimeout(grace);
      ws?.close();
    };
  }, []);

  if (!down) return null;
  const restart = desktop?.restartServer;
  const onRestart = async () => {
    if (!restart) return;
    setRestarting(true);
    setError('');
    try {
      const r = await restart();
      if (r.ok) location.reload();
      else setError(r.error ?? 'No pude arrancar el servidor.');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setRestarting(false);
    }
  };

  return (
    <div className="fixed inset-x-0 top-0 z-[100] flex justify-center p-3 pt-14" role="alert">
      <div className="flex w-full max-w-xl items-start gap-3 rounded-lg border border-destructive/40 bg-card p-4 text-sm shadow-lg">
        <ServerOff className="mt-0.5 size-4 shrink-0 text-destructive" />
        <div className="min-w-0 flex-1 space-y-1">
          <p className="font-medium">El servidor de Reel Studio no responde</p>
          <p className="text-muted-foreground">
            {restart
              ? 'Mientras tanto nada se carga ni se guarda. Reinícialo; la página se recarga sola cuando vuelva.'
              : desktop
                ? 'Mientras tanto nada se carga ni se guarda. Cierra y vuelve a abrir la app para arrancarlo de nuevo.'
                : 'Mientras tanto nada se carga ni se guarda. Ábrelo desde la app de escritorio, o con npm start en la carpeta studio; la página se recarga sola cuando vuelva.'}
          </p>
          {error && <p className="break-words text-destructive">{error}</p>}
        </div>
        {restart ? (
          <Button size="sm" onClick={onRestart} disabled={restarting}>
            <RotateCw className={restarting ? 'animate-spin' : undefined} />
            {restarting ? 'Reiniciando…' : 'Reiniciar servidor'}
          </Button>
        ) : (
          <Button size="sm" variant="outline" onClick={() => retryNow.current()}>
            <RotateCw />
            Reintentar
          </Button>
        )}
      </div>
    </div>
  );
}
