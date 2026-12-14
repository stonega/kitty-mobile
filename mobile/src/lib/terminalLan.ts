// Keep input on the current socket until the verified LAN also accepts
// a WebSocket. A window change or reconnect invalidates a pending switch.
export function switchWhenLanOpens(
  active: { current: WebSocket | null },
  lan: WebSocket,
  onReady: () => void,
) {
  const previous = active.current;
  let pending = true;
  const timeout = setTimeout(cancel, 4000);

  function cancel() {
    if (!pending) return;
    pending = false;
    clearTimeout(timeout);
    lan.close();
  }

  lan.onopen = () => {
    if (!pending) return;
    if (!previous || active.current !== previous || previous.readyState !== WebSocket.OPEN) {
      cancel();
      return;
    }
    pending = false;
    clearTimeout(timeout);
    active.current = lan;
    previous.close();
    onReady();
  };
  return cancel;
}
