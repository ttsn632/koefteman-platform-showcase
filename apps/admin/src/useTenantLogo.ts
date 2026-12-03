import { useEffect, useState } from 'react';
import { loadTenantLogo, logoImageSource, NO_LOGO, type TenantLogo } from './tenantLogo';

// The current restaurant's logo for every signed-in role (the shell shows it top left) and the image address to
// render. An uploaded logo is downloaded with the member's session into an object URL, released when it changes.
export function useTenantLogo(db: any, tenantId: string | null) {
  const [logo, setLogo] = useState<TenantLogo>(NO_LOGO);
  const [src, setSrc] = useState<string | null>(null);

  useEffect(() => {
    setLogo(NO_LOGO);
    if (!tenantId) return;
    let current = true;
    void loadTenantLogo(db, tenantId).then(next => { if (current) setLogo(next); }, () => {});
    return () => { current = false; };
  }, [tenantId]);

  useEffect(() => {
    // The previous image stays until the next one is ready (revoking its object URL does not unload a shown image).
    let current = true, objectUrl: string | null = null;
    void logoImageSource(db, logo, blob => (objectUrl = URL.createObjectURL(blob))).then(next => {
      if (current) setSrc(next);
      else if (objectUrl) URL.revokeObjectURL(objectUrl);
    });
    return () => { current = false; if (objectUrl) URL.revokeObjectURL(objectUrl); };
  }, [logo.source, logo.path, logo.url]);

  return { logo, src, setLogo };
}
