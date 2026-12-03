import { Clock, Wifi } from 'lucide-react';

// The two purple notes from the flyers ("Ohne Warten: online bestellen, abholen" and "Free WiFi"), on /schueler.
// Lucide icons (already the shop's icon set) drawn inline; the text carries the meaning.
export function ServicePills() {
  return <ul className="service-pills" aria-label="Service">
    <li><Clock size={16} strokeWidth={2.25} aria-hidden="true" focusable="false"/>Ohne Warten: online bestellen, abholen</li>
    <li><Wifi size={16} strokeWidth={2.25} aria-hidden="true" focusable="false"/>Free WiFi</li>
  </ul>;
}
