import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import DigitalReceiptPage from './DigitalReceiptPage';
import { loadDigitalReceipt, receiptTokenFromHash, type ReceiptAnswer } from './digitalReceipt';
import { loadShopConfig } from './shopConfig';
import '@fontsource-variable/inter';
import './digital-receipt.css';

// <shop>/beleg#<token>'s own light entry (beleg.html, docs/KUNDENDISPLAY.md "Digitaler Bon"): no shop code, no
// supabase-js, no consent banner, no tracking pixel. Reads the token from the fragment and asks the database once.
function Root() {
  const [answer, setAnswer] = useState<ReceiptAnswer | null>(null);
  useEffect(() => {
    let live = true;
    const token = receiptTokenFromHash(window.location.hash);
    if (!token) { setAnswer({ state: 'not_found' }); return; }
    void loadShopConfig({ VITE_SUPABASE_URL: import.meta.env.VITE_SUPABASE_URL, VITE_SUPABASE_ANON_KEY: import.meta.env.VITE_SUPABASE_ANON_KEY }, input => fetch(input))
      .then(config => loadDigitalReceipt(config, token, (input, init) => fetch(input, init)))
      .then(next => { if (live) setAnswer(next); }, () => { if (live) setAnswer({ state: 'error' }); });
    return () => { live = false; };
  }, []);
  return <DigitalReceiptPage answer={answer} />;
}
createRoot(document.getElementById('root')!).render(<StrictMode><Root /></StrictMode>);
