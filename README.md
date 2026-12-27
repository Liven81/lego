# Lego

Lievens Lego-collectie als installeerbare webapp (PWA), mobiel-first.
Live (zodra repo + Pages klaar zijn): https://liven81.github.io/lego/

## Wat zit erin

- 111 sets overgezet van de Wix-pagina (naam, leeftijd, aantal stukken, foto in `fotos/`),
  waarvan 3 als SOLD gemarkeerd. De set die op Wix alleen "41033" heette, staat als
  nummer 41033 met lege naam in de app. Setnummers stonden verder niet op Wix en zijn
  dus niet verzonnen; ze kunnen per set aangevuld worden via "Bewerk".
- Zoeken op naam/nummer/thema, filter Alles / In bezit / SOLD, sorteren op naam,
  stukken (hoog-laag en laag-hoog), leeftijd en aankoopdatum.
- Statistieken: sets in bezit, stukken in bezit, aantal SOLD.
- SOLD-knop op elke kaart: één tik markeert als verkocht (met datum en badge),
  nog eens tikken maakt het ongedaan.
- Set toevoegen met legonummer als eerste veld (met "Zoek op"-link naar Rebrickable),
  naam, stukken, leeftijd, thema, aankoopdatum, prijs en optionele foto-URL.
  Automatisch naam/stukken opzoeken op nummer kan pas met een gratis
  Rebrickable- of Brickset-API-key; zonder key is er geen betrouwbare publieke bron.
- Bewerken en verwijderen van alle sets, met zichtbare validatie.
- Sync over alle toestellen via Supabase (project "Vocabulaire", tabel `lego_sets`,
  zie `supabase-lego.sql` in de workspace): één keer inloggen per toestel met
  hetzelfde account als HoReCaLog/Recepten, daarna automatisch. Offline wijzigingen
  gaan in een wachtrij en syncen zodra er verbinding is. Eerste login voegt lokaal
  en cloud samen zonder dubbels (nieuwste wijziging wint); daarna is de cloud de
  bron van waarheid en propageren verwijderingen mee.
- Back-up export/import (JSON) in de footer als extra vangnet.
- Versie zichtbaar in de footer + `versie.json` + update-banner, network-first
  service worker.

## Versies

- v1.0 (26 december 2026): eerste versie met de 111 Wix-sets, SOLD-knop,
  toevoegen/bewerken/verwijderen, statistieken en Supabase-sync.
