import { useEffect } from 'react';

export function useBrowserLifetime() {
  useEffect(() => {
    let socket: WebSocket | undefined;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let suspended = false;
    const connect = () => {
      if (suspended) return;
      const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
      const connection = new WebSocket(`${protocol}//${location.host}/api/browser`);
      socket = connection;
      connection.onclose = () => {
        if (!suspended && socket === connection) retry = setTimeout(connect, 1000);
      };
    };
    const pause = () => {
      suspended = true;
      clearTimeout(retry);
      const connection = socket;
      socket = undefined;
      connection?.close();
    };
    const resume = () => {
      if (suspended) {
        suspended = false;
        connect();
      }
    };
    connect();
    // pagehide also handles the back/forward cache; visibility changes keep the socket open.
    window.addEventListener('pagehide', pause);
    window.addEventListener('pageshow', resume);
    return () => {
      pause();
      window.removeEventListener('pagehide', pause);
      window.removeEventListener('pageshow', resume);
    };
  }, []);
}
