import { useCallback, useEffect, useRef, useState } from 'react';

const MESSAGES = {
  denied: 'Location is turned off for this site. Allow it in your browser or phone settings, then try again.',
  unavailable: 'Your location couldn’t be found. Check that location is on and you have a signal, then try again.',
  unsupported: 'This browser can’t share your location.',
};

/**
 * The user's live position, only while switched on. Nothing is requested until
 * start() runs from a tap, and stop() ends tracking.
 * status: 'off' | 'locating' | 'on' | 'error'
 */
export function useUserLocation() {
  const [state, setState] = useState({ status: 'off', position: null, error: null });
  const watchRef = useRef(null);

  const clear = useCallback(() => {
    if (watchRef.current != null) navigator.geolocation?.clearWatch(watchRef.current);
    watchRef.current = null;
  }, []);

  const stop = useCallback(() => {
    clear();
    setState({ status: 'off', position: null, error: null });
  }, [clear]);

  const start = useCallback(() => {
    if (!navigator.geolocation) {
      setState({ status: 'error', position: null, error: MESSAGES.unsupported });
      return;
    }
    clear();
    setState({ status: 'locating', position: null, error: null });
    watchRef.current = navigator.geolocation.watchPosition(
      ({ coords }) => setState({
        status: 'on',
        error: null,
        position: { lng: coords.longitude, lat: coords.latitude, accuracy: coords.accuracy },
      }),
      (err) => {
        const denied = err.code === 1;
        setState((prev) => {
          // A dropped signal mid-drive keeps the last known position
          if (!denied && prev.position) return prev;
          return { status: 'error', position: null, error: denied ? MESSAGES.denied : MESSAGES.unavailable };
        });
        if (denied) clear();
      },
      { enableHighAccuracy: true, timeout: 20000, maximumAge: 5000 },
    );
  }, [clear]);

  useEffect(() => clear, [clear]);

  return { ...state, start, stop };
}
