# Lego

Lievens Lego-collectie als installeerbare webapp (PWA), mobiel-first.
Live: https://liven81.github.io/lego/

## Wat zit erin

- 111 sets overgezet van de Wix-pagina (naam, leeftijd, aantal stukken, foto in `fotos/`),
  waarvan 3 als SOLD gemarkeerd. De set die op Wix alleen "41033" heette, staat als
  nummer 41033 met lege naam in de app. Setnummers stonden verder niet op Wix en zijn
  dus niet verzonnen; ze worden eenmalig toegewezen via "Nummers invullen".
- Zoeken op naam/nummer/thema, filter Alles / In bezit / Te koop / SOLD, sorteren standaard op setnummer
  (laag-hoog; ook hoog-laag, sets zonder nummer achteraan), verder op naam, stukken
  (hoog-laag en laag-hoog) en leeftijd. Aankoopdatum, verkoopdatum en prijs worden
  bewust niet bijgehouden (de Supabase-kolommen bestaan nog maar blijven ongebruikt).
- Statistieken: sets in bezit, stukken in bezit, aantal SOLD.
- Een kaart aanklikken opent het bewerkformulier; daar staan pas de statusknoppen
  "Markeer als te koop" en "Markeer als SOLD". Op de kaarten zelf staan geen
  knoppen, alleen een TE KOOP- of SOLD-badge als status. Een set is in bezit
  (eventueel te koop) of SOLD: SOLD markeren wist te koop, en te koop markeren
  op een SOLD-set zet hem terug in bezit. Te-koop-sets tellen mee in de
  statistieken "sets in bezit" en "stukken in bezit".
- Set toevoegen met alleen een legonummer volstaat: de app haalt naam, aantal
  stukken, thema, leeftijd en foto zelf op uit `catalogus.json` en vult alles
  in. In het formulier kan dat ook expliciet met de knop "Haal info op". Een
  bestaande (Nederlandse) naam wordt nooit overschreven; stukken en thema
  worden met de officiële waarden bijgewerkt en de foto wordt altijd de
  officiële catalogusfoto, zodat alle sets dezelfde soort foto hebben (er is
  geen handmatig foto-URL-veld meer). Leeftijd: leeg wordt officieel
  ingevuld ("6+", "18+", ...), een bestaande notatie waarvan het begincijfer
  klopt met de officiële minimumleeftijd blijft staan ("6-12" bij 6+), en
  een afwijkende leeftijd wordt rechtgezet met een melding. Sets zonder
  nummer houden hun foto tot het nummer toegewezen is; heeft de catalogus
  geen foto of leeftijd voor een nummer, dan blijft de bestaande waarde
  staan en zegt de app dat.
- Foto's staan volledig en onbijgesneden in het overzicht (vierkant kader,
  witte achtergrond), en bovenaan de geopende set staat dezelfde foto nog
  eens groot, met SOLD-/TE KOOP-badge als die van toepassing is.
- "Sets als te koop markeren" in de footer: setnummers plakken (één per
  regel of komma-gescheiden) en in één keer als te koop markeren, met
  melding hoeveel gemarkeerd zijn, hoeveel er al te koop stonden en welke
  nummers niet in de collectie gevonden zijn.
- Knop "Foto's en leeftijd bijwerken": haalt in één tik voor alle sets met
  nummer de officiële foto op en kijkt de leeftijd na, met voortgang en een
  eindmelding met aantallen (bijgewerkt, zonder nummer overgeslagen, nummer
  niet gevonden, geen leeftijd/foto in de catalogus). Alleen echt gewijzigde
  sets syncen mee.
- "Nummers invullen": compacte lijst van de sets in bezit zonder nummer, één
  invoerveld per set. Nummer invoeren bewaart meteen, haalt thema/stukken op en
  toont per rij het resultaat, met voortgangsteller (x van 108).
- Ontbrekende blokjes per set, in de geopende set: artikelnummer invoeren
  (elementnummer zoals 4211067 bepaalt onderdeel + kleur, onderdeelnummer
  zoals 3001 alleen het onderdeel) en naam/kleur worden zelf ingevuld uit
  `onderdelen.json`; aantal met +/-, verwijderen, BESTELD-badge. Onbekende
  nummers worden toch bewaard met een duidelijke melding. Op de kaart staat
  een rustige "🧩 x ontbrekend"-aanduiding.
- "Bestellijst ontbrekende blokjes": alles gegroepeerd per artikelnummer +
  kleur met totaal en verdeling per set, bestellijst kopiëren (alleen
  niet-besteld of alles, met vinkje) of downloaden als .txt, per artikel
  als besteld markeren, en bij levering per set afvinken met "Ontvangen"
  zodra het blokje in de juiste set zit.
- Bewerken en verwijderen van alle sets, met zichtbare validatie.
- Sync over alle toestellen via Supabase (project "Vocabulaire", tabel `lego_sets`,
  zie `supabase-lego.sql` in de workspace): één keer inloggen per toestel met
  hetzelfde account als HoReCaLog/Recepten, daarna automatisch. Offline wijzigingen
  gaan in een wachtrij en syncen zodra er verbinding is. Eerste login voegt lokaal
  en cloud samen zonder dubbels (nieuwste wijziging wint); daarna is de cloud de
  bron van waarheid en propageren verwijderingen mee.
- Back-up export/import (JSON) in de footer als extra vangnet.
- Versie zichtbaar in de footer + `versie.json` + update-banner, network-first
  service worker. `catalogus.json` en `onderdelen.json` worden lazy geladen
  (alleen bij een lookup), niet vooraf gecachet.

## Catalogus (setinfo op nummer)

`catalogus.json` is gegenereerd op 27 december 2026 uit Rebrickable's publieke
catalogus-downloads (`sets.csv.gz` + `themes.csv.gz` van
cdn.rebrickable.com/media/downloads/; geen API-key nodig en de downloads-pagina
staat gebruik voor elk doel toe). De Rebrickable-API zelf vereist een key en die
hoort niet in deze publieke repo/app. Per basis-setnummer staan naam, aantal
stukken, wortelthema en foto-URL in het bestand (29.116 sleutels, 1,85 MB,
±560 KB gzip).
De minimumleeftijd per set komt uit de Brickset-gegevens in het open
R-package `jbryer/brickset` (dataset `legosets`, 1970-2025, velden `number`,
`numberVariant`, `agerange_min`), meegeleverd in het CRAN-pakket
`brickset_2026.0.0` zodat er geen Brickset-account of API-key nodig is;
Rebrickable's `sets.csv` heeft zelf geen leeftijd. Dekking: 9.649
nummer+variant-combinaties met leeftijd uit 21.546 Brickset-rijen, goed voor
9.321 van de 29.116 catalogussleutels (vooral moderne sets; oudere sets en
promoties missen vaak een leeftijd). Steekproef: 75192 = 16+, 10280 = 18+,
41033 = 6+. Verversen kan Muse met `~/workspace/lego/genereer-catalogus.py`
(staat bewust niet in de repo; parseert `legosets.rda` met het Python-pakket
`rdata`) en daarna `catalogus.json` opnieuw pushen.

## Onderdelen (ontbrekende blokjes op artikelnummer)

`onderdelen.json` is gegenereerd op 27 december 2026 uit dezelfde publieke
Rebrickable-downloads (`parts.csv.gz` + `elements.csv.gz` + `colors.csv.gz`):
65.417 onderdelen, 114.894 elementen (elementnummer -> onderdeel + kleur),
27.700 extra designnummers en 275 kleuren, met index-tabellen voor namen en
kleuren (8,43 MB ruw, ±1,91 MB gzip; lazy geladen bij het eerste ontbrekende
blokje). Er staan bewust geen onderdelenfoto's in: daar is geen geverifieerd
URL-patroon voor. Verversen kan Muse met
`~/workspace/lego/genereer-onderdelen.py` en daarna `onderdelen.json`
opnieuw pushen.

## Versies

- v1.3.1 (27 december 2026): de twee eenmalige bulkfuncties verwijderd na
  gebruik: de knop "Foto's en leeftijd bijwerken" en de footer-sectie
  "Sets als te koop markeren". Per-set lookup (met leeftijd) en te koop
  per set blijven werken; geen data gewijzigd.

- v1.3 (27 december 2026): leeftijd automatisch invullen op setnummer (uit
  Brickset-gegevens in de catalogus; bestaande "6-12"-notatie blijft staan
  als het begincijfer klopt, afwijkende leeftijd wordt rechtgezet met
  melding); knop "Foto's en leeftijd bijwerken" voor alle sets met nummer
  tegelijk, met voortgang en eindmelding; foto's volledig en onbijgesneden
  in het overzicht en groot bovenaan de geopende set.

- v1.2 (27 december 2026): sorteren op setnummer; ontbrekende blokjes per set
  op artikelnummer met automatische naam/kleur uit de onderdelen-catalogus;
  bestellijst om alles in één keer te bestellen (kopiëren/downloaden, besteld
  markeren) en bij levering per set af te vinken met "Ontvangen".
  Verkoopdatum en prijs volledig verwijderd, foto-URL-veld verwijderd en alle
  sets krijgen de officiële catalogusfoto zodra het nummer bekend is (41033
  meteen in de seed). Voor sync van ontbrekende blokjes over toestellen moet
  Lieven één keer `supabase-lego-ontbrekend.sql` draaien in Supabase (project
  Vocabulaire); tot dan werken ze lokaal en degradeert de sync netjes, net
  zoals bij "te koop".

- v1.1 (27 december 2026): SOLD- en te-koop-knop alleen nog in het formulier na
  aanklikken van een set (badges + Te koop-filter op de kaarten), aankoopdatum
  volledig verwijderd, setinfo automatisch ophalen op nummer uit de
  Rebrickable-catalogus, "Nummers invullen"-modus om de 107 sets in bezit zonder
  nummer eenmalig een nummer te geven. Voor sync van "te koop" over toestellen
  moet Lieven één keer `supabase-lego-te-koop.sql` draaien in Supabase (project
  Vocabulaire); tot dan werkt te koop lokaal en degradeert de sync netjes.
- v1.0 (26 december 2026): eerste versie met de 111 Wix-sets, SOLD-knop,
  toevoegen/bewerken/verwijderen, statistieken en Supabase-sync.
