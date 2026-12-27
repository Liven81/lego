# Lego

Lievens Lego-collectie als installeerbare webapp (PWA), mobiel-first.
Live: https://liven81.github.io/lego/

## Wat zit erin

- 111 sets overgezet van de Wix-pagina (naam, leeftijd, aantal stukken, foto in `fotos/`),
  waarvan 3 als SOLD gemarkeerd. De set die op Wix alleen "41033" heette, staat als
  nummer 41033 met lege naam in de app. Setnummers stonden verder niet op Wix en zijn
  dus niet verzonnen; ze worden eenmalig toegewezen via "Nummers invullen".
- Zoeken op naam/nummer/thema, filter Alles / In bezit / Te koop / SOLD, sorteren op naam,
  stukken (hoog-laag en laag-hoog) en leeftijd. Geen aankoopdatum: die wordt
  bewust niet bijgehouden (de Supabase-kolom bestaat nog maar blijft ongebruikt).
- Statistieken: sets in bezit, stukken in bezit, aantal SOLD.
- Een kaart aanklikken opent het bewerkformulier; daar staan pas de statusknoppen
  "Markeer als te koop" en "Markeer als SOLD". Op de kaarten zelf staan geen
  knoppen, alleen een TE KOOP- of SOLD-badge als status. Een set is in bezit
  (eventueel te koop) of SOLD: SOLD markeren wist te koop, en te koop markeren
  op een SOLD-set zet hem terug in bezit. Te-koop-sets tellen mee in de
  statistieken "sets in bezit" en "stukken in bezit".
- Set toevoegen met alleen een legonummer volstaat: de app haalt naam, aantal
  stukken, thema en foto zelf op uit `catalogus.json` en vult alles in. In het
  formulier kan dat ook expliciet met de knop "Haal info op". Een bestaande
  (Nederlandse) naam en foto worden nooit overschreven; stukken en thema worden
  wel met de officiële waarden bijgewerkt.
- "Nummers invullen": compacte lijst van de sets in bezit zonder nummer, één
  invoerveld per set. Nummer invoeren bewaart meteen, haalt thema/stukken op en
  toont per rij het resultaat, met voortgangsteller (x van 108).
- Bewerken en verwijderen van alle sets, met zichtbare validatie.
- Sync over alle toestellen via Supabase (project "Vocabulaire", tabel `lego_sets`,
  zie `supabase-lego.sql` in de workspace): één keer inloggen per toestel met
  hetzelfde account als HoReCaLog/Recepten, daarna automatisch. Offline wijzigingen
  gaan in een wachtrij en syncen zodra er verbinding is. Eerste login voegt lokaal
  en cloud samen zonder dubbels (nieuwste wijziging wint); daarna is de cloud de
  bron van waarheid en propageren verwijderingen mee.
- Back-up export/import (JSON) in de footer als extra vangnet.
- Versie zichtbaar in de footer + `versie.json` + update-banner, network-first
  service worker. `catalogus.json` wordt lazy geladen (alleen bij een lookup),
  niet vooraf gecachet.

## Catalogus (setinfo op nummer)

`catalogus.json` is gegenereerd op 27 december 2026 uit Rebrickable's publieke
catalogus-downloads (`sets.csv.gz` + `themes.csv.gz` van
cdn.rebrickable.com/media/downloads/; geen API-key nodig en de downloads-pagina
staat gebruik voor elk doel toe). De Rebrickable-API zelf vereist een key en die
hoort niet in deze publieke repo/app. Per basis-setnummer staan naam, aantal
stukken, wortelthema en foto-URL in het bestand (29.115 sleutels, 1,73 MB,
±551 KB gzip). Verversen kan Muse met `~/workspace/lego/genereer-catalogus.py`
(staat bewust niet in de repo) en daarna `catalogus.json` opnieuw pushen.

## Versies

- v1.1 (27 december 2026): SOLD- en te-koop-knop alleen nog in het formulier na
  aanklikken van een set (badges + Te koop-filter op de kaarten), aankoopdatum
  volledig verwijderd, setinfo automatisch ophalen op nummer uit de
  Rebrickable-catalogus, "Nummers invullen"-modus om de 107 sets in bezit zonder
  nummer eenmalig een nummer te geven. Voor sync van "te koop" over toestellen
  moet Lieven één keer `supabase-lego-te-koop.sql` draaien in Supabase (project
  Vocabulaire); tot dan werkt te koop lokaal en degradeert de sync netjes.
- v1.0 (26 december 2026): eerste versie met de 111 Wix-sets, SOLD-knop,
  toevoegen/bewerken/verwijderen, statistieken en Supabase-sync.
