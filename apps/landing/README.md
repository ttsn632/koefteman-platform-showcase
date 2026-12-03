# koefteman.de – Haltestelle („Bald online“)

Statische Haltestelle für koefteman.de mit Impressum und Datenschutz, ausgeliefert als Cloudflare Worker `koefteman-landing`.
Das Deployment läuft über Cloudflare Workers Builds: Root-Verzeichnis `apps/landing`, kein Build-Befehl, Deploy-Befehl `npx wrangler deploy`.
Zum Go-live wird koefteman.de auf die Bestell-App umgestellt; diese Seite entfällt dann.
