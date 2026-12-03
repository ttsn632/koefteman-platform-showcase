import { supabase } from './main';
import UstaRoot from './UstaRoot';

// The app "Usta" (usta.html, docs/USTA_APP.md): main.tsx loads this for data-app="usta"; everything else is UstaRoot.
export default function UstaApp() {
  return <UstaRoot db={supabase} />;
}
