# Synthetic mail fixtures

Invented content only (names, companies, addresses, IBANs and amounts are fictional); no customer or supplier data.

| File | What it is |
|---|---|
| `mail-lieferant.eml` | Supplier mail, text and HTML body (quoted-printable, umlauts, "Ş"), invoice PDF attached. From the parser scout's sample set (`kp-rag-parser-scout`, generated with Python `email`). |
| `mail-steuerbuero.msg` | Outlook message (MS-OXMSG), Unicode properties, plain-text body, one PDF attachment (in the mini stream). Same sample set (generated with the `cfb` writer). |
| `mail-weitergeleitet.msg` | Outlook message with 8-bit properties in code page 1252, an HTML-only body (style, hidden preview text, script, list), a 9 KB JPEG (regular sectors), a hidden inline logo and an attached Outlook message (embedded, method 5) with its own PDF. Generated for these tests with `cfb@1.2.2` (not a dependency of the platform). |
| `kein-mail.doc` | A Compound File that is no mail (a `WordDocument` stream): must be refused like any other unsupported file. |
