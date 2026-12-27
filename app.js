// Lego — Lievens collectie. Data lokaal in localStorage, gesynct via
// Supabase (project "Vocabulaire", tabel lego_sets) zodra ingelogd.
// Zelfde patronen als de Recepten-app: offline wachtrij, eerste merge
// als union, daarna cloud als bron van waarheid.
// Setinfo (naam/stukken/thema/foto/leeftijd) komt uit catalogus.json en onderdeelinfo
// (naam/kleur op artikelnummer) uit onderdelen.json, beide gegenereerd uit
// Rebrickable's publieke catalogus-downloads (geen API-key in de app);
// zie README en ~/workspace/lego/genereer-catalogus.py /
// genereer-onderdelen.py om te verversen.
const APP_VERSIE = "1.3";
const SUPABASE_URL = "https://ckxgvhslgofmyylrztpp.supabase.co";
const SUPABASE_KEY = "sb_publishable_gAdpyJCQJK3Zad65WCEhwg_Glq5Xs8T";

const SETS_SLEUTEL = "lego-sets";
const SEED_SLEUTEL = "lego-seed-gedaan";
const WACHTRIJ_SLEUTEL = "lego-sync-wachtrij";
const VERWIJDERD_SLEUTEL = "lego-verwijderd";
const EERSTE_SYNC_SLEUTEL = "lego-eerste-sync-gedaan";
const SYNC_ACTIEF_SLEUTEL = "lego-sync-actief";

const app = document.getElementById("app");
let sets = [];
let zoekterm = "";
let filter = "alles"; // alles | bezit | sold
let sortering = "nummer-laag"; // standaard: setnummer laag-hoog (Lieven, 27-12-2026)
let formulier = null; // null | {id: string|null}  (id null = nieuwe set)
let verwijderZeker = false;
let laatsteKaartId = null; // kaart waaruit het formulier geopend werd
let nummerModus = false;
let nummerModusIds = []; // momentopname: sets in bezit zonder nummer bij openen
let nummerResultaten = {}; // id -> {soort, tekst} zichtbaar resultaat per rij
let bestelModus = false;
let bestelStatus = null; // {soort, tekst} zichtbaar resultaat in de bestellijst
let bestelAlleenNietBesteld = true; // kopieerkeuze in de bestellijst
let scrollVoorModus = 0;
let catalogus = null;
let catalogusBelofte = null;
let onderdelen = null;
let onderdelenBelofte = null;
let formulierFotoUrl = null; // foto van de geopende set (niet handmatig bewerkbaar)
let ontbrekendStatus = null; // {soort, tekst} in de ontbrekende-blokjes-sectie
let bulkStatus = null; // {soort, tekst} resultaat van foto+leeftijd-bulkactie
let bulkBezig = false;
// Supabase-kolommen die Lieven nog moet toevoegen met een SQL-blok; de sync
// degradeert netjes zolang ze ontbreken (zie upsertRijen/pasCloudToe).
const OPTIONELE_KOLOMMEN = [
  { veld: "te_koop", sql: "supabase-lego-te-koop.sql", label: "\"te koop\"" },
  { veld: "ontbrekend", sql: "supabase-lego-ontbrekend.sql", label: "ontbrekende blokjes" }
];
let kolomOntbreekt = { te_koop: false, ontbrekend: false };

let syncClient = null;
let syncGebruiker = null;
let syncBezig = false;
let syncOpnieuw = false;
let laatsteSync = 0;

/* ---------- Hulpfuncties ---------- */
function esc(s) {
  return String(s == null ? "" : s)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}
function laadJson(sleutel, fallback) {
  try {
    const w = JSON.parse(localStorage.getItem(sleutel));
    return w == null ? fallback : w;
  } catch (e) { return fallback; }
}
function nieuweId() {
  if (window.crypto && crypto.randomUUID) return "set-" + crypto.randomUUID();
  return "set-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 10);
}
function vandaagIso() {
  const d = new Date();
  return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") +
    "-" + String(d.getDate()).padStart(2, "0");
}
function getalNl(n) { return Number(n || 0).toLocaleString("nl-BE"); }
function titelVan(s) { return s.naam || (s.nummer ? "Set " + s.nummer : "Naamloze set"); }
let toastTimer = null;
function toast(tekst) {
  const el = document.getElementById("toast");
  el.textContent = tekst;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 3200);
}
function bewaarSets() { localStorage.setItem(SETS_SLEUTEL, JSON.stringify(sets)); }
function leeftijdGetal(s) {
  const m = String(s.leeftijd || "").match(/\d+/);
  return m ? parseInt(m[0], 10) : 999;
}
// Aankoopdatum, verkoopdatum en prijs worden niet bijgehouden (Lieven,
// 27-12-2026): velden overal strippen, ook uit oude lokale data, back-ups
// en de cloud-rij. De Supabase-kolommen blijven ongebruikt bestaan.
const GESTRIPTE_VELDEN = ["aankoopdatum", "sold_datum", "prijs"];
function stripVelden(s) {
  if (s) for (const veld of GESTRIPTE_VELDEN) delete s[veld];
  return s;
}
// Ontbrekende blokjes per set: [{artikelnummer, naam, kleur, aantal, besteld}].
// Dubbele rijen (zelfde artikelnummer + kleur) worden samengevoegd.
function normaliseerOntbrekend(lijst) {
  if (!Array.isArray(lijst)) return [];
  const perSleutel = new Map();
  for (const item of lijst) {
    if (!item || !String(item.artikelnummer || "").trim()) continue;
    const schoon = {
      artikelnummer: String(item.artikelnummer).trim(),
      naam: String(item.naam || "").trim(),
      kleur: String(item.kleur || "").trim(),
      aantal: Math.max(1, Math.floor(Number(item.aantal)) || 1),
      besteld: !!item.besteld
    };
    const sleutel = schoon.artikelnummer.toLowerCase() + "|" + schoon.kleur.toLowerCase();
    const bestaand = perSleutel.get(sleutel);
    if (bestaand) {
      bestaand.aantal += schoon.aantal;
      if (!bestaand.naam && schoon.naam) bestaand.naam = schoon.naam;
      bestaand.besteld = bestaand.besteld && schoon.besteld;
    } else {
      perSleutel.set(sleutel, schoon);
    }
  }
  return [...perSleutel.values()];
}
function ontbrekendTotaal(s) {
  return (s.ontbrekend || []).reduce((som, item) => som + (Number(item.aantal) || 0), 0);
}
// Statuslogica: in bezit (eventueel te koop) óf SOLD, nooit beide.
function normaliseerSet(s) {
  if (!s) return s;
  stripVelden(s);
  s.te_koop = !!s.te_koop && !s.sold;
  s.ontbrekend = normaliseerOntbrekend(s.ontbrekend || []);
  return s;
}
function scrollNaar(el, blok) {
  if (!el) return;
  try { el.scrollIntoView({ behavior: "smooth", block: blok || "start" }); } catch (e) { /* geen scroll */ }
}
function kaartElement(id) {
  return [...app.querySelectorAll(".kaart")].find((el) => el.dataset.id === String(id)) || null;
}

/* ---------- Catalogus (setinfo op nummer) ---------- */
function laadCatalogus() {
  if (catalogus) return Promise.resolve(catalogus);
  if (!catalogusBelofte) {
    catalogusBelofte = fetch("catalogus.json")
      .then((antwoord) => {
        if (!antwoord.ok) throw new Error("catalogus " + antwoord.status);
        return antwoord.json();
      })
      .then((data) => { catalogus = data; return data; })
      .catch((e) => { catalogusBelofte = null; throw e; });
  }
  return catalogusBelofte;
}
// "75192" vindt variant -1, "75192-1" ook, "0011-2" vindt die variant zelf.
function catalogusZoek(cat, invoer) {
  const schoon = String(invoer || "").trim().toLowerCase().replace(/\s+/g, "");
  if (!schoon || !cat || !cat.sets) return null;
  let sleutel = null;
  if (cat.sets[schoon]) sleutel = schoon;
  else {
    const basis = schoon.replace(/-\d+$/, "");
    if (basis !== schoon && cat.sets[basis]) sleutel = basis;
  }
  if (!sleutel) return null;
  const [naam, stukken, themaIndex, fotoPad, leeftijdMin] = cat.sets[sleutel];
  return {
    sleutel, naam: naam || "", stukken: stukken == null ? null : Number(stukken),
    thema: themaIndex == null ? null : (cat.themas[themaIndex] || null),
    foto_url: fotoPad ? "https://cdn.rebrickable.com/media/sets/" + fotoPad + ".jpg" : null,
    leeftijdMin: leeftijdMin == null ? null : Number(leeftijdMin),
    leeftijd: leeftijdMin == null ? null : Number(leeftijdMin) + "+"
  };
}
async function haalSetInfoOp(nummer) {
  const cat = await laadCatalogus();
  return catalogusZoek(cat, nummer);
}
// Leeftijdregel (Lieven, 27-12-2026): leeg veld wordt officieel ingevuld;
// een bestaande notatie waarvan het begincijfer klopt met de officiële
// minimumleeftijd blijft staan ("6-12" bij officieel 6+); wijkt het
// begincijfer af, dan wordt de officiële leeftijd gezet. Kent de catalogus
// geen leeftijd, dan blijft de bestaande waarde staan.
function leeftijdBeslissing(bestaand, info) {
  const huidig = String(bestaand || "").trim();
  if (!info || info.leeftijdMin == null)
    return { waarde: huidig || null, actie: "geen-info" };
  if (!huidig) return { waarde: info.leeftijd, actie: "gevuld" };
  const m = huidig.match(/\d+/);
  if (m && parseInt(m[0], 10) === info.leeftijdMin)
    return { waarde: huidig, actie: "behouden" };
  return { waarde: info.leeftijd, actie: "rechtgezet" };
}
function leeftijdMelding(beslissing, info) {
  if (!info || info.leeftijdMin == null)
    return " Voor dit nummer kent de catalogus geen leeftijd; de bestaande leeftijd blijft staan.";
  if (beslissing.actie === "rechtgezet")
    return ` Leeftijd rechtgezet naar officieel ${info.leeftijd}.`;
  return ` Leeftijd ${beslissing.waarde}.`;
}

/* ---------- Onderdelen (ontbrekende blokjes op artikelnummer) ---------- */
function laadOnderdelen() {
  if (onderdelen) return Promise.resolve(onderdelen);
  if (!onderdelenBelofte) {
    onderdelenBelofte = fetch("onderdelen.json")
      .then((antwoord) => {
        if (!antwoord.ok) throw new Error("onderdelen " + antwoord.status);
        return antwoord.json();
      })
      .then((data) => {
        // Index voor onderdeelnummer -> rij, eenmalig opbouwen bij laden.
        data._perNummer = new Map(data.onderdelen.map((rij, i) => [rij[0], i]));
        onderdelen = data;
        return data;
      })
      .catch((e) => { onderdelenBelofte = null; throw e; });
  }
  return onderdelenBelofte;
}
// Elementnummer (bv. 4211067) bepaalt onderdeel + kleur; onderdeel- of
// designnummer (bv. 3001) alleen het onderdeel.
function onderdeelZoek(data, invoer) {
  const schoon = String(invoer || "").trim().toLowerCase().replace(/\s+/g, "");
  if (!schoon || !data) return null;
  const kandidaten = [schoon];
  const zonderNullen = schoon.replace(/^0+(?=\d)/, "");
  if (zonderNullen !== schoon) kandidaten.push(zonderNullen);
  const maak = (oi, ki, soort) => ({
    soort,
    onderdeelnummer: data.onderdelen[oi][0],
    naam: data.namen[data.onderdelen[oi][1]] || "",
    kleur: ki == null ? null : (data.kleuren[ki] ? data.kleuren[ki][0] : null)
  });
  for (const kandidaat of kandidaten) {
    const element = data.elementen[kandidaat];
    if (element) return maak(element[0], element[1], "element");
  }
  for (const kandidaat of kandidaten) {
    if (data._perNummer.has(kandidaat))
      return maak(data._perNummer.get(kandidaat), null, "onderdeel");
    if (data.designs[kandidaat] != null)
      return maak(data.designs[kandidaat], null, "onderdeel");
  }
  return null;
}
async function haalOnderdeelInfoOp(artikelnummer) {
  const data = await laadOnderdelen();
  return onderdeelZoek(data, artikelnummer);
}

/* ---------- Weergave ---------- */
function statistieken() {
  // Te-koop-sets tellen gewoon mee in bezit en stukken; alleen SOLD niet.
  const bezit = sets.filter((s) => !s.sold);
  return {
    bezit: bezit.length,
    stukken: bezit.reduce((som, s) => som + (Number(s.stukken) || 0), 0),
    teKoop: bezit.filter((s) => s.te_koop).length,
    sold: sets.length - bezit.length
  };
}
function zichtbareSets() {
  const q = zoekterm.trim().toLowerCase();
  let lijst = sets.filter((s) => {
    if (filter === "bezit" && s.sold) return false;
    if (filter === "tekoop" && !(s.te_koop && !s.sold)) return false;
    if (filter === "sold" && !s.sold) return false;
    if (!q) return true;
    return (s.naam || "").toLowerCase().includes(q) ||
      String(s.nummer || "").toLowerCase().includes(q) ||
      (s.thema || "").toLowerCase().includes(q);
  });
  const opNaam = (a, b) => titelVan(a).localeCompare(titelVan(b), "nl", { sensitivity: "base" });
  if (sortering === "stukken-hoog") lijst.sort((a, b) => (b.stukken || 0) - (a.stukken || 0) || opNaam(a, b));
  else if (sortering === "stukken-laag") lijst.sort((a, b) => (a.stukken || 0) - (b.stukken || 0) || opNaam(a, b));
  else if (sortering === "leeftijd") lijst.sort((a, b) => leeftijdGetal(a) - leeftijdGetal(b) || opNaam(a, b));
  else if (sortering === "nummer-laag" || sortering === "nummer-hoog") {
    const richting = sortering === "nummer-laag" ? 1 : -1;
    lijst.sort((a, b) => vergelijkSetnummer(a, b, richting) || opNaam(a, b));
  }
  else lijst.sort(opNaam);
  return lijst;
}
// Numeriek op basisnummer, variant na het streepje als tiebreak; sets
// zonder nummer altijd achteraan, in beide richtingen.
function setnummerDelen(s) {
  const nummer = String(s.nummer || "").trim().toLowerCase();
  if (!nummer) return null;
  const m = nummer.match(/^(\d+)([a-z]*)(?:-(\d+))?/);
  if (!m) return { basis: null, rest: nummer, variant: 0 };
  return { basis: parseInt(m[1], 10), rest: m[2] || "", variant: m[3] ? parseInt(m[3], 10) : 0 };
}
function vergelijkSetnummer(a, b, richting) {
  const da = setnummerDelen(a), db = setnummerDelen(b);
  if (!da && !db) return 0;
  if (!da) return 1;
  if (!db) return -1;
  let verschil = 0;
  if (da.basis != null && db.basis != null) verschil = da.basis - db.basis;
  else if (da.basis != null) verschil = -1;
  else if (db.basis != null) verschil = 1;
  if (!verschil) verschil = da.rest.localeCompare(db.rest);
  if (!verschil) verschil = da.variant - db.variant;
  return verschil * richting;
}
function fotoHtml(s) {
  const bron = s.foto_url || s.foto;
  if (bron) return `<img class="foto" src="${esc(bron)}" alt="${esc(titelVan(s))}" loading="lazy">`;
  return `<div class="geen-foto">${esc(s.nummer || "Lego")}<small>${esc(s.naam || "geen foto")}</small></div>`;
}
function kaartHtml(s) {
  const meta = [];
  if (s.leeftijd) meta.push(`<span>Leeftijd ${esc(s.leeftijd)}</span>`);
  if (s.stukken != null) meta.push(`<span>${getalNl(s.stukken)} stukken</span>`);
  if (s.thema) meta.push(`<span>${esc(s.thema)}</span>`);
  const ontbrekend = ontbrekendTotaal(s);
  if (ontbrekend) meta.push(`<span class="meta-ontbrekend">🧩 ${ontbrekend} ontbrekend</span>`);
  // Geen knoppen op de kaart: aanklikken opent het formulier, daar staan
  // pas de statusknoppen. Badges en de ontbrekend-aanduiding zijn status.
  return `<article class="kaart${s.sold ? " verkocht" : ""}" data-id="${esc(s.id)}"
    role="button" tabindex="0" aria-label="Open ${esc(titelVan(s))}">
    <div class="foto-wrap">${fotoHtml(s)}${s.sold ? '<span class="sold-badge">SOLD</span>' : ""}${s.te_koop && !s.sold ? '<span class="te-koop-badge">TE KOOP</span>' : ""}</div>
    <div class="kaart-body">
      ${s.nummer ? `<div class="kaart-nummer">${esc(s.nummer)}</div>` : ""}
      <div class="kaart-titel">${esc(titelVan(s))}</div>
      <div class="kaart-meta">${meta.join("")}</div>
    </div>
  </article>`;
}
/* ---------- Ontbrekende blokjes (sectie in de geopende set) ---------- */
function ontbrekendRijHtml(item, index) {
  return `<div class="ontbrekend-rij" data-index="${index}">
    <div class="ontbrekend-info">
      <span class="ontbrekend-artikel">${esc(item.artikelnummer)}</span>
      <span class="ontbrekend-naam">${esc(item.naam || "Onbekend onderdeel")}</span>
      <span class="ontbrekend-kleur">${esc(item.kleur || "kleur niet opgegeven")}</span>
      ${item.besteld ? '<span class="besteld-badge">BESTELD</span>' : ""}
    </div>
    <div class="ontbrekend-aantal">
      <button type="button" data-ontbrekend-actie="min" data-index="${index}"
        aria-label="Eén minder van ${esc(item.artikelnummer)}">−</button>
      <span class="aantal-getal">${item.aantal}</span>
      <button type="button" data-ontbrekend-actie="plus" data-index="${index}"
        aria-label="Eén meer van ${esc(item.artikelnummer)}">+</button>
      <button type="button" class="ontbrekend-verwijder" data-ontbrekend-actie="verwijder"
        data-index="${index}" aria-label="Verwijder ${esc(item.artikelnummer)}">✕</button>
    </div>
  </div>`;
}
function ontbrekendSectieHtml(set) {
  const lijst = set.ontbrekend || [];
  return `<div class="ontbrekend-sectie" id="ontbrekend-sectie">
    <h3>Ontbrekende blokjes${lijst.length ? ` <span class="ontbrekend-totaal">(${ontbrekendTotaal(set)} stuks)</span>` : ""}</h3>
    ${lijst.length
      ? `<div class="ontbrekend-lijst">${lijst.map(ontbrekendRijHtml).join("")}</div>`
      : `<p class="ontbrekend-leeg">Nog geen ontbrekende blokjes bij deze set.</p>`}
    <div class="ontbrekend-toevoegrij">
      <input id="o-artikel" type="text" inputmode="numeric" autocomplete="off"
        placeholder="Artikelnummer" aria-label="Artikelnummer van het ontbrekende blokje">
      <input id="o-aantal" type="number" inputmode="numeric" min="1" step="1" value="1"
        aria-label="Aantal">
      <input id="o-kleur" type="text" autocomplete="off"
        placeholder="Kleur (optioneel)" aria-label="Kleur (optioneel)">
      <button type="button" class="zoek-op-btn" id="o-voeg-toe">Voeg toe</button>
    </div>
    <p class="hint ontbrekend-hint">Artikelnummer van het blokje zelf (elementnummer,
      bv. 4211067, of onderdeelnummer, bv. 3001): naam en kleur vult de app zelf in.</p>
    <p class="info-status${ontbrekendStatus && ontbrekendStatus.soort ? " " + esc(ontbrekendStatus.soort) : ""}" id="o-status"${ontbrekendStatus ? "" : " hidden"}>${ontbrekendStatus ? esc(ontbrekendStatus.tekst) : ""}</p>
  </div>`;
}
// Grote foto bovenaan de geopende set: dezelfde bron als de kaart
// (foto_url heeft voorrang), onbijgesneden. Geen foto = geen leeg kader.
function formulierFotoHtml(set) {
  const bron = formulierFotoUrl || (set ? set.foto : null);
  if (!bron) return "";
  const verkocht = !!(set && set.sold);
  const teKoop = !!(set && set.te_koop && !set.sold);
  return `<div class="formulier-foto-wrap${verkocht ? " verkocht" : ""}" id="formulier-foto-wrap">
    <img class="formulier-foto" src="${esc(bron)}" alt="${esc(set ? titelVan(set) : "Setfoto")}">
    ${verkocht ? '<span class="sold-badge">SOLD</span>' : ""}${teKoop ? '<span class="te-koop-badge">TE KOOP</span>' : ""}
  </div>`;
}
function werkFormulierFotoBij() {
  const paneel = document.getElementById("formulier-paneel");
  if (!paneel) return;
  const set = formulier && formulier.id
    ? sets.find((x) => x.id === formulier.id) : null;
  const html = formulierFotoHtml(set);
  const oud = document.getElementById("formulier-foto-wrap");
  if (oud && html) {
    const houder = document.createElement("div");
    houder.innerHTML = html;
    oud.replaceWith(houder.firstElementChild);
  } else if (oud && !html) {
    oud.remove();
  } else if (!oud && html) {
    const kop = paneel.querySelector("h2");
    if (kop) kop.insertAdjacentHTML("afterend", html);
  }
}
function formulierHtml() {
  const bestaand = formulier && formulier.id
    ? sets.find((s) => s.id === formulier.id) : null;
  const s = bestaand || {
    nummer: "", naam: "", leeftijd: "", stukken: "", thema: ""
  };
  return `<section class="formulier-paneel" id="formulier-paneel">
    <h2>${bestaand ? "Set bewerken" : "Set toevoegen"}</h2>
    ${formulierFotoHtml(bestaand)}
    <div class="veld">
      <label for="f-nummer">Legonummer <span class="hint">(bv. 75192 — alleen het nummer volstaat, de rest vult de app zelf in)</span></label>
      <div class="nummer-rij">
        <input id="f-nummer" type="text" inputmode="numeric" autocomplete="off"
          value="${esc(s.nummer || "")}" placeholder="Setnummer">
        <button type="button" class="zoek-op-btn" id="f-haal-info">Haal info op</button>
      </div>
      <p class="info-status" id="f-info-status" hidden></p>
    </div>
    <div class="veld">
      <label for="f-naam">Naam</label>
      <input id="f-naam" type="text" autocomplete="off" value="${esc(s.naam || "")}" placeholder="Naam van de set">
    </div>
    <div class="veld-rij">
      <div class="veld">
        <label for="f-stukken">Aantal stukken</label>
        <input id="f-stukken" type="number" inputmode="numeric" min="0" step="1"
          value="${s.stukken == null ? "" : esc(s.stukken)}" placeholder="bv. 7541">
      </div>
      <div class="veld">
        <label for="f-leeftijd">Leeftijd</label>
        <input id="f-leeftijd" type="text" autocomplete="off" value="${esc(s.leeftijd || "")}" placeholder="bv. 18+ of 6-12">
      </div>
    </div>
    <div class="veld">
      <label for="f-thema">Thema <span class="hint">(optioneel)</span></label>
      <input id="f-thema" type="text" autocomplete="off" value="${esc(s.thema || "")}" placeholder="bv. Technic">
    </div>
    ${bestaand ? `<div class="sold-rij">
      <button type="button" class="te-koop-toggle-btn${bestaand.te_koop && !bestaand.sold ? " is-te-koop" : ""}" id="f-te-koop"
        aria-pressed="${bestaand.te_koop && !bestaand.sold ? "true" : "false"}">${bestaand.te_koop && !bestaand.sold ? "TE KOOP ✓ — niet meer te koop" : "Markeer als te koop"}</button>
      <button type="button" class="sold-toggle-btn${bestaand.sold ? " is-sold" : ""}" id="f-sold"
        aria-pressed="${bestaand.sold ? "true" : "false"}">${bestaand.sold ? "SOLD ✓ — terug in bezit" : "Markeer als SOLD"}</button>
    </div>
    ${ontbrekendSectieHtml(bestaand)}`
    : `<p class="hint ontbrekend-hint">Ontbrekende blokjes kan je toevoegen zodra de set bewaard is.</p>`}
    <p class="foutmelding" id="f-fout" hidden></p>
    <div class="formulier-knoppen">
      <button type="button" class="bewaar-btn" id="f-bewaar">${bestaand ? "Bewaar wijzigingen" : "Set toevoegen"}</button>
      <button type="button" class="annuleer-btn" id="f-annuleer">Annuleer</button>
      ${bestaand ? `<button type="button" class="verwijder-btn${verwijderZeker ? " zeker" : ""}" id="f-verwijder">${verwijderZeker ? "Zeker verwijderen?" : "Verwijder set"}</button>` : ""}
    </div>
  </section>`;
}
function bezitZonderNummer() {
  return sets.filter((s) => !s.sold && !s.nummer);
}
function bestelTotalen() {
  const groepen = bestelGroepen();
  return {
    blokjes: groepen.reduce((som, g) => som + g.totaal, 0),
    artikelen: groepen.length
  };
}
function render() {
  if (nummerModus) return renderNummerModus();
  if (bestelModus) return renderBestellijst();
  const stats = statistieken();
  const zonderNummer = bezitZonderNummer().length;
  const lijst = zichtbareSets();
  const chips = [
    ["alles", "Alles", sets.length],
    ["bezit", "In bezit", stats.bezit],
    ["tekoop", "Te koop", stats.teKoop],
    ["sold", "SOLD", stats.sold]
  ].map(([waarde, label, aantal]) =>
    `<button type="button" class="chip${filter === waarde ? " actief" : ""}" data-filter="${waarde}">${label}<span class="aantal">${aantal}</span></button>`
  ).join("");
  app.innerHTML = `
    <h1>Lego</h1>
    <p class="subtitel">Je collectie, altijd bij de hand.</p>
    <div class="stats">
      <div class="stat"><span class="getal">${getalNl(stats.bezit)}</span><span class="label">sets in bezit</span></div>
      <div class="stat"><span class="getal">${getalNl(stats.stukken)}</span><span class="label">stukken in bezit</span></div>
      <div class="stat"><span class="getal">${getalNl(stats.sold)}</span><span class="label">SOLD</span></div>
    </div>
    ${formulier ? formulierHtml() : ""}
    ${zonderNummer ? `<button type="button" class="nummers-btn" id="nummers-btn">Nummers invullen <span>${zonderNummer} ${zonderNummer === 1 ? "set" : "sets"} in bezit zonder nummer</span></button>` : ""}
    ${bestelKnopHtml()}
    <button type="button" class="nummers-btn bulk-btn" id="bulk-btn"${bulkBezig ? " disabled" : ""}>Foto's en leeftijd bijwerken <span>officiële foto en leeftijd ophalen voor alle sets met nummer</span></button>
    <p class="info-status bulk-status${bulkStatus && bulkStatus.soort ? " " + esc(bulkStatus.soort) : ""}" id="bulk-status"${bulkStatus ? "" : " hidden"}>${bulkStatus ? esc(bulkStatus.tekst) : ""}</p>
    <div class="zoekrij">
      <div class="zoekveld">
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.8-3.8"/></svg>
        <input id="zoek" type="search" placeholder="Zoek op naam of nummer" value="${esc(zoekterm)}" aria-label="Zoeken">
      </div>
      <button type="button" class="toevoeg-hoofd-btn" id="toevoeg-btn">+ Set</button>
    </div>
    <div class="chips">${chips}</div>
    <div class="filterrij">
      <label for="sortering">Sorteer</label>
      <select id="sortering">
        <option value="naam"${sortering === "naam" ? " selected" : ""}>Naam (A-Z)</option>
        <option value="nummer-laag"${sortering === "nummer-laag" ? " selected" : ""}>Setnummer (laag-hoog)</option>
        <option value="nummer-hoog"${sortering === "nummer-hoog" ? " selected" : ""}>Setnummer (hoog-laag)</option>
        <option value="stukken-hoog"${sortering === "stukken-hoog" ? " selected" : ""}>Stukken (hoog-laag)</option>
        <option value="stukken-laag"${sortering === "stukken-laag" ? " selected" : ""}>Stukken (laag-hoog)</option>
        <option value="leeftijd"${sortering === "leeftijd" ? " selected" : ""}>Leeftijd</option>
      </select>
    </div>
    <p class="resultaat-aantal">${lijst.length} ${lijst.length === 1 ? "set" : "sets"} getoond</p>
    ${lijst.length
      ? `<div class="kaarten">${lijst.map(kaartHtml).join("")}</div>`
      : `<p class="leeg">Geen sets gevonden.<br>Pas je zoekopdracht of filter aan, of voeg een set toe met de knop "+ Set".</p>`}
  `;
  koppelEvents();
}
/* ---------- Bulk: foto + leeftijd bijwerken voor alle sets ---------- */
// Eén tik haalt voor elke set met nummer de officiële catalogusfoto op en
// kijkt de leeftijd na (leeftijdBeslissing). Alleen foto en leeftijd worden
// bijgewerkt; naam/stukken/thema blijven zoals ze zijn. Sync-mutaties
// alleen voor sets die echt veranderen.
async function werkFotoLeeftijdBij() {
  if (bulkBezig) return;
  if (formulier) {
    toast("Sluit eerst de geopende set, dan kan de bulkactie draaien.");
    scrollNaar(document.getElementById("formulier-paneel"));
    return;
  }
  const scroll = window.scrollY || 0;
  bulkBezig = true;
  const knop = document.getElementById("bulk-btn");
  const statusEl = document.getElementById("bulk-status");
  const toonVoortgang = (tekst) => {
    if (statusEl) {
      statusEl.className = "info-status bulk-status bezig";
      statusEl.textContent = tekst;
      statusEl.hidden = false;
    }
    if (knop) knop.disabled = true;
  };
  toonVoortgang("Catalogus laden…");
  let cat = null;
  try {
    cat = await laadCatalogus();
  } catch (e) {
    bulkBezig = false;
    bulkStatus = { soort: "fout", tekst:
      "De catalogus kon niet geladen worden (offline?). Er is niets bijgewerkt; probeer opnieuw met verbinding." };
    render();
    window.scrollTo(0, scroll);
    return;
  }
  const metNummer = sets.filter((set) => set.nummer);
  const zonderNummer = sets.length - metNummer.length;
  let fotoBijgewerkt = 0, leeftijdBijgewerkt = 0, geenLeeftijd = 0, geenFoto = 0;
  const nietGevonden = [];
  const gewijzigd = [];
  for (let i = 0; i < metNummer.length; i++) {
    const set = metNummer[i];
    toonVoortgang(`Foto's en leeftijd bijwerken… ${i + 1} van ${metNummer.length} sets nagekeken.`);
    if (i % 20 === 19) await new Promise((r) => setTimeout(r, 0));
    const info = catalogusZoek(cat, set.nummer);
    if (!info) {
      nietGevonden.push(`${set.nummer} (${titelVan(set)})`);
      continue;
    }
    let veranderd = false;
    if (info.foto_url) {
      if (set.foto_url !== info.foto_url) {
        set.foto_url = info.foto_url;
        fotoBijgewerkt++;
        veranderd = true;
      }
    } else {
      geenFoto++;
    }
    const beslissing = leeftijdBeslissing(set.leeftijd, info);
    if (info.leeftijdMin == null) geenLeeftijd++;
    if (beslissing.waarde !== (set.leeftijd || null)) {
      set.leeftijd = beslissing.waarde;
      leeftijdBijgewerkt++;
      veranderd = true;
    }
    if (veranderd) gewijzigd.push(set);
  }
  for (const set of gewijzigd) {
    set.updated_at = new Date().toISOString();
    normaliseerSet(set);
    syncMutatie({ actie: "upsert", set: { ...set } });
  }
  if (gewijzigd.length) bewaarSets();
  bulkBezig = false;
  const delen = [];
  if (!gewijzigd.length && !nietGevonden.length && !zonderNummer)
    delen.push("Alles klopt al: alle sets hebben de officiële foto en de juiste leeftijd.");
  else {
    delen.push(`${fotoBijgewerkt} ${fotoBijgewerkt === 1 ? "foto" : "foto's"} bijgewerkt, ` +
      `${leeftijdBijgewerkt} ${leeftijdBijgewerkt === 1 ? "leeftijd" : "leeftijden"} bijgewerkt ` +
      `(${metNummer.length} sets met nummer nagekeken).`);
  }
  if (zonderNummer)
    delen.push(`${zonderNummer} ${zonderNummer === 1 ? "set" : "sets"} zonder nummer overgeslagen.`);
  if (nietGevonden.length) {
    const genoemd = nietGevonden.slice(0, 8).join(", ");
    delen.push(`${nietGevonden.length} ${nietGevonden.length === 1 ? "nummer" : "nummers"} niet in de catalogus gevonden: ${genoemd}` +
      (nietGevonden.length > 8 ? ` en nog ${nietGevonden.length - 8}` : "") + ".");
  }
  if (geenLeeftijd)
    delen.push(`Voor ${geenLeeftijd} ${geenLeeftijd === 1 ? "set" : "sets"} kent de catalogus geen leeftijd; de bestaande leeftijd blijft daar staan.`);
  if (geenFoto)
    delen.push(`Voor ${geenFoto} ${geenFoto === 1 ? "set" : "sets"} heeft de catalogus geen foto; de bestaande foto blijft daar staan.`);
  bulkStatus = {
    soort: nietGevonden.length ? "fout" : "ok",
    tekst: delen.join(" ")
  };
  render();
  window.scrollTo(0, scroll);
  toast(gewijzigd.length
    ? `Foto's en leeftijd bijgewerkt (${gewijzigd.length} ${gewijzigd.length === 1 ? "set" : "sets"} gewijzigd).`
    : "Foto's en leeftijd nagekeken: niets te wijzigen.");
}

/* ---------- Bestellijst ontbrekende blokjes ---------- */
// Gegroepeerd per artikelnummer + kleur, met de verdeling per set eronder,
// zodat alles in één keer besteld en bij levering per set verdeeld kan worden.
function bestelGroepen() {
  const perSleutel = new Map();
  for (const set of sets) {
    for (const item of set.ontbrekend || []) {
      const sleutel = item.artikelnummer.toLowerCase() + "|" + (item.kleur || "").toLowerCase();
      let groep = perSleutel.get(sleutel);
      if (!groep) {
        groep = {
          sleutel, artikelnummer: item.artikelnummer, naam: item.naam || "",
          kleur: item.kleur || "", totaal: 0, rijen: []
        };
        perSleutel.set(sleutel, groep);
      }
      if (!groep.naam && item.naam) groep.naam = item.naam;
      groep.totaal += item.aantal;
      groep.rijen.push({ set, item });
    }
  }
  const groepen = [...perSleutel.values()];
  for (const groep of groepen) {
    groep.besteld = groep.rijen.every((rij) => rij.item.besteld);
    groep.nietBesteldAantal = groep.rijen
      .filter((rij) => !rij.item.besteld)
      .reduce((som, rij) => som + rij.item.aantal, 0);
    groep.rijen.sort((a, b) =>
      vergelijkSetnummer(a.set, b.set, 1) ||
      titelVan(a.set).localeCompare(titelVan(b.set), "nl", { sensitivity: "base" }));
  }
  groepen.sort((a, b) => {
    const da = setnummerDelen({ nummer: a.artikelnummer });
    const db = setnummerDelen({ nummer: b.artikelnummer });
    let verschil = 0;
    if (da && db && da.basis != null && db.basis != null) verschil = da.basis - db.basis;
    if (!verschil) verschil = a.artikelnummer.localeCompare(b.artikelnummer, "nl", { numeric: true });
    if (!verschil) verschil = a.kleur.localeCompare(b.kleur, "nl");
    return verschil;
  });
  return groepen;
}
function bestelKnopHtml() {
  const totalen = bestelTotalen();
  if (!totalen.blokjes) {
    return `<button type="button" class="nummers-btn bestel-btn" id="bestel-btn" disabled>
      Bestellijst ontbrekende blokjes <span>nog geen ontbrekende blokjes — voeg ze toe in een geopende set</span></button>`;
  }
  return `<button type="button" class="nummers-btn bestel-btn" id="bestel-btn">
    Bestellijst ontbrekende blokjes <span>${totalen.blokjes} ${totalen.blokjes === 1 ? "blokje" : "blokjes"} · ${totalen.artikelen} ${totalen.artikelen === 1 ? "artikel" : "artikelen"}</span></button>`;
}
function bestelGroepHtml(groep) {
  return `<div class="bestel-groep${groep.besteld ? " besteld" : ""}" data-sleutel="${esc(groep.sleutel)}">
    <div class="bestel-kop">
      <div class="bestel-info">
        <span class="ontbrekend-artikel">${esc(groep.artikelnummer)}</span>
        <span class="ontbrekend-naam">${esc(groep.naam || "Onbekend onderdeel")}</span>
        <span class="ontbrekend-kleur">${esc(groep.kleur || "kleur niet opgegeven")}</span>
        ${groep.besteld ? '<span class="besteld-badge">BESTELD</span>' : ""}
      </div>
      <div class="bestel-totaal">${groep.totaal}×</div>
    </div>
    <div class="bestel-rijen">
      ${groep.rijen.map((rij) => `<div class="bestel-rij">
        <span class="bestel-set">${rij.set.nummer ? esc(rij.set.nummer) + " — " : ""}${esc(titelVan(rij.set))}: ${rij.item.aantal} ${rij.item.aantal === 1 ? "stuk" : "stuks"}${rij.item.besteld ? ' <span class="besteld-badge">BESTELD</span>' : ""}</span>
        <button type="button" class="ontvangen-btn" data-ontvangen
          data-set-id="${esc(rij.set.id)}" data-artikel="${esc(rij.item.artikelnummer)}"
          data-kleur="${esc(rij.item.kleur || "")}">Ontvangen</button>
      </div>`).join("")}
    </div>
    <button type="button" class="besteld-toggle-btn${groep.besteld ? " is-besteld" : ""}"
      data-besteld-toggle data-sleutel="${esc(groep.sleutel)}"
      aria-pressed="${groep.besteld ? "true" : "false"}">${groep.besteld
        ? "BESTELD ✓ — toch niet besteld"
        : "Markeer als besteld"}</button>
  </div>`;
}
function renderBestellijst() {
  const groepen = bestelGroepen();
  const totalen = {
    blokjes: groepen.reduce((som, g) => som + g.totaal, 0),
    artikelen: groepen.length,
    nietBesteld: groepen.reduce((som, g) => som + g.nietBesteldAantal, 0)
  };
  app.innerHTML = `
    <h1>Bestellijst</h1>
    <p class="subtitel">Alle ontbrekende blokjes samen, gegroepeerd per artikel.
      Bestel alles in één keer, markeer als besteld, en vink bij levering per set
      af met "Ontvangen" zodra het blokje in de juiste set zit.</p>
    <p class="nummer-voortgang">${totalen.blokjes
      ? `${totalen.blokjes} ${totalen.blokjes === 1 ? "blokje" : "blokjes"} · ${totalen.artikelen} ${totalen.artikelen === 1 ? "artikel" : "artikelen"} · nog ${totalen.nietBesteld} niet besteld`
      : "Geen ontbrekende blokjes meer. Alles compleet!"}</p>
    <button type="button" class="annuleer-btn klaar-btn" data-terug>Terug naar overzicht</button>
    ${groepen.length ? `
    <div class="bestel-kopieer">
      <label class="bestel-vinkje">
        <input type="checkbox" id="bestel-alleen-niet-besteld"${bestelAlleenNietBesteld ? " checked" : ""}>
        Alleen niet-bestelde artikelen kopiëren
      </label>
      <div class="bestel-kopieer-knoppen">
        <button type="button" class="bewaar-btn" id="bestel-kopieer">Kopieer bestellijst</button>
        <button type="button" class="annuleer-btn" id="bestel-download">Download als .txt</button>
      </div>
      <p class="info-status" id="bestel-status"${bestelStatus ? "" : " hidden"}>${bestelStatus ? esc(bestelStatus.tekst) : ""}</p>
    </div>
    <div class="bestel-lijst">${groepen.map(bestelGroepHtml).join("")}</div>
    <button type="button" class="annuleer-btn klaar-btn" data-terug>Terug naar overzicht</button>`
    : `<p class="leeg">Er ontbreekt niets meer.<br>Ontbrekende blokjes voeg je toe in een geopende set.</p>`}
  `;
  const statusEl = document.getElementById("bestel-status");
  if (statusEl && bestelStatus && bestelStatus.soort)
    statusEl.className = "info-status " + bestelStatus.soort;
  app.querySelectorAll("[data-terug]").forEach((b) =>
    b.addEventListener("click", () => {
      bestelModus = false;
      bestelStatus = null;
      render();
      window.scrollTo(0, scrollVoorModus);
    }));
  const vinkje = document.getElementById("bestel-alleen-niet-besteld");
  if (vinkje) vinkje.addEventListener("change", () => {
    bestelAlleenNietBesteld = vinkje.checked;
  });
  const kopieerBtn = document.getElementById("bestel-kopieer");
  if (kopieerBtn) kopieerBtn.addEventListener("click", kopieerBestellijst);
  const downloadBtn = document.getElementById("bestel-download");
  if (downloadBtn) downloadBtn.addEventListener("click", () => {
    downloadBestellijst();
    bestelStatus = { soort: "ok", tekst: "Bestellijst gedownload als tekstbestand." };
    renderBestellijst();
  });
  app.querySelectorAll("[data-besteld-toggle]").forEach((b) =>
    b.addEventListener("click", () => wisselBesteld(b.dataset.sleutel)));
  app.querySelectorAll("[data-ontvangen]").forEach((b) =>
    b.addEventListener("click", () =>
      markeerOntvangen(b.dataset.setId, b.dataset.artikel, b.dataset.kleur)));
}
function bestellijstTekst() {
  const groepen = bestelGroepen()
    .map((groep) => ({
      ...groep,
      aantal: bestelAlleenNietBesteld ? groep.nietBesteldAantal : groep.totaal
    }))
    .filter((groep) => groep.aantal > 0);
  const regels = groepen.map((groep) =>
    `${groep.artikelnummer} — ${groep.naam || "Onbekend onderdeel"} — ` +
    `${groep.kleur || "kleur niet opgegeven"} — ${groep.aantal}x`);
  return ["Bestellijst ontbrekende Lego-blokjes", ...regels].join("\n");
}
function downloadBestellijst() {
  const blob = new Blob([bestellijstTekst() + "\n"], { type: "text/plain;charset=utf-8" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = "lego-bestellijst-" + vandaagIso() + ".txt";
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}
async function kopieerBestellijst() {
  const tekst = bestellijstTekst();
  const aantalRegels = tekst.split("\n").length - 1;
  if (!aantalRegels) {
    bestelStatus = { soort: "fout", tekst: bestelAlleenNietBesteld
      ? "Alles is al besteld, dus er valt niets te kopiëren. Vink het vinkje uit om toch alles te kopiëren."
      : "De bestellijst is leeg." };
    if (bestelModus) renderBestellijst();
    return;
  }
  let gelukt = false;
  try {
    await navigator.clipboard.writeText(tekst);
    gelukt = true;
  } catch (e) {
    // Terugval voor browsers zonder clipboard-API.
    try {
      const veld = document.createElement("textarea");
      veld.value = tekst;
      veld.style.position = "fixed";
      veld.style.opacity = "0";
      document.body.appendChild(veld);
      veld.select();
      gelukt = document.execCommand("copy");
      veld.remove();
    } catch (e2) { gelukt = false; }
  }
  if (gelukt) {
    bestelStatus = { soort: "ok", tekst: `Bestellijst gekopieerd (${aantalRegels} ${aantalRegels === 1 ? "artikel" : "artikelen"}${bestelAlleenNietBesteld ? ", alleen niet-besteld" : ""}). Plak ze in je bestelling.` };
    toast("Bestellijst gekopieerd.");
  } else {
    downloadBestellijst();
    bestelStatus = { soort: "fout", tekst: "Kopiëren lukte niet in deze browser; de bestellijst is als tekstbestand gedownload." };
  }
  if (bestelModus) renderBestellijst();
}
function bewaarSetWijziging(set) {
  set.updated_at = new Date().toISOString();
  normaliseerSet(set);
  bewaarSets();
  syncMutatie({ actie: "upsert", set: { ...set } });
}
function wisselBesteld(sleutel) {
  const groep = bestelGroepen().find((g) => g.sleutel === sleutel);
  if (!groep) return;
  const nieuw = !groep.besteld;
  const geraakt = new Set();
  for (const rij of groep.rijen) {
    rij.item.besteld = nieuw;
    geraakt.add(rij.set);
  }
  for (const set of geraakt) bewaarSetWijziging(set);
  const scroll = window.scrollY || 0;
  bestelStatus = { soort: "ok", tekst: nieuw
    ? `${groep.artikelnummer} (${groep.naam || "onbekend onderdeel"}) gemarkeerd als besteld voor alle sets.`
    : `${groep.artikelnummer} staat weer als niet besteld.` };
  renderBestellijst();
  window.scrollTo(0, scroll);
  toast(bestelStatus.tekst);
}
function markeerOntvangen(setId, artikelnummer, kleur) {
  const set = sets.find((s) => s.id === setId);
  if (!set) return;
  const index = (set.ontbrekend || []).findIndex((item) =>
    item.artikelnummer.toLowerCase() === String(artikelnummer).toLowerCase() &&
    (item.kleur || "").toLowerCase() === String(kleur || "").toLowerCase());
  if (index === -1) return;
  const [item] = set.ontbrekend.splice(index, 1);
  bewaarSetWijziging(set);
  const scroll = window.scrollY || 0;
  bestelStatus = { soort: "ok", tekst:
    `✓ ${item.aantal}× ${item.artikelnummer} ontvangen en bij “${titelVan(set)}” gezet. ` +
    "Dat blokje ontbreekt daar niet meer." };
  renderBestellijst();
  window.scrollTo(0, scroll);
  toast(bestelStatus.tekst);
}

/* ---------- Nummers invullen (eenmalig toewijzen) ---------- */
function nummerVoortgangTekst() {
  const bezit = sets.filter((s) => !s.sold);
  const met = bezit.filter((s) => s.nummer).length;
  return `${met} van ${bezit.length} sets in bezit hebben een nummer` +
    (bezit.length - met ? ` — nog ${bezit.length - met} te gaan` : " — klaar!");
}
function nummerRijHtml(s) {
  const resultaat = nummerResultaten[s.id];
  const meta = [];
  if (s.leeftijd) meta.push(`Leeftijd ${esc(s.leeftijd)}`);
  if (s.stukken != null) meta.push(`${getalNl(s.stukken)} stukken`);
  if (s.thema) meta.push(esc(s.thema));
  const bron = s.foto_url || s.foto;
  return `<div class="nummer-rij-item${s.nummer ? " gedaan" : ""}" data-id="${esc(s.id)}">
    ${bron ? `<img class="nummer-thumb" src="${esc(bron)}" alt="" loading="lazy">`
      : `<div class="nummer-thumb geen">Lego</div>`}
    <div class="nummer-info">
      <div class="nummer-naam">${esc(titelVan(s))}</div>
      <div class="kaart-meta"><span>${meta.join(" · ")}</span></div>
      <p class="nummer-resultaat${resultaat ? " " + resultaat.soort : ""}" data-resultaat>${resultaat ? esc(resultaat.tekst) : ""}</p>
    </div>
    <input class="nummer-invoer" type="text" inputmode="numeric" autocomplete="off"
      placeholder="Nummer" aria-label="Setnummer voor ${esc(titelVan(s))}"
      value="${esc(s.nummer || "")}">
  </div>`;
}
function renderNummerModus() {
  const rijen = nummerModusIds
    .map((id) => sets.find((s) => s.id === id)).filter(Boolean);
  app.innerHTML = `
    <h1>Nummers invullen</h1>
    <p class="subtitel">Vul per set het legonummer in. De app haalt er meteen thema,
      aantal stukken, leeftijd en de officiële foto bij; je eigen naam blijft staan.
      Bewaren gebeurt vanzelf zodra je het veld verlaat of op Enter drukt.</p>
    <p class="nummer-voortgang" id="nummer-voortgang">${esc(nummerVoortgangTekst())}</p>
    <button type="button" class="annuleer-btn klaar-btn" data-klaar>Klaar — terug naar overzicht</button>
    <div class="nummer-lijst">${rijen.map(nummerRijHtml).join("")}</div>
    <button type="button" class="annuleer-btn klaar-btn" data-klaar>Klaar — terug naar overzicht</button>
  `;
  app.querySelectorAll("[data-klaar]").forEach((b) =>
    b.addEventListener("click", () => {
      nummerModus = false;
      render();
      window.scrollTo(0, scrollVoorModus);
    }));
  app.querySelectorAll(".nummer-rij-item").forEach((rij) => {
    const invoer = rij.querySelector(".nummer-invoer");
    invoer.addEventListener("change", () => bewaarNummer(rij, invoer, false));
    invoer.addEventListener("keydown", (e) => {
      if (e.key === "Enter") { e.preventDefault(); bewaarNummer(rij, invoer, true); }
    });
  });
}
async function bewaarNummer(rij, invoer, gaNaarVolgende) {
  const set = sets.find((s) => s.id === rij.dataset.id);
  if (!set) return;
  const nummer = invoer.value.trim();
  const resultaatEl = rij.querySelector("[data-resultaat]");
  const toon = (soort, tekst) => {
    nummerResultaten[set.id] = { soort, tekst };
    resultaatEl.className = "nummer-resultaat " + soort;
    resultaatEl.textContent = tekst;
  };
  const werkVoortgangBij = () => {
    const el = document.getElementById("nummer-voortgang");
    if (el) el.textContent = nummerVoortgangTekst();
    rij.classList.toggle("gedaan", !!set.nummer);
  };
  const volgende = () => {
    if (!gaNaarVolgende) return;
    const invoeren = [...app.querySelectorAll(".nummer-invoer")];
    const i = invoeren.indexOf(invoer);
    const leeg = invoeren.slice(i + 1).find((el) => !el.value.trim()) ||
      invoeren.find((el) => !el.value.trim());
    if (leeg) { leeg.focus(); scrollNaar(leeg, "center"); }
    else invoer.blur();
  };
  if (!nummer) {
    if (set.nummer) {
      set.nummer = null;
      set.updated_at = new Date().toISOString();
      normaliseerSet(set);
      bewaarSets();
      syncMutatie({ actie: "upsert", set: { ...set } });
      toon("neutraal", "Nummer gewist.");
      werkVoortgangBij();
    }
    return;
  }
  if (!/^[\dA-Za-z-]+$/.test(nummer)) {
    toon("fout", "Een legonummer bevat alleen cijfers, letters en streepjes.");
    return;
  }
  if (nummer === set.nummer && nummerResultaten[set.id]) { volgende(); return; }
  toon("bezig", "Bewaren en info ophalen…");
  let info = null, catalogusFout = false;
  try { info = await haalSetInfoOp(nummer); } catch (e) { catalogusFout = true; }
  set.nummer = nummer;
  let beslissing = null;
  if (info) {
    if (!set.naam) set.naam = info.naam;
    if (info.stukken != null) set.stukken = info.stukken;
    if (info.thema) set.thema = info.thema;
    beslissing = leeftijdBeslissing(set.leeftijd, info);
    set.leeftijd = beslissing.waarde;
    // Uniforme officiële catalogusfoto zodra het nummer bekend is.
    if (info.foto_url) set.foto_url = info.foto_url;
  }
  set.updated_at = new Date().toISOString();
  normaliseerSet(set);
  bewaarSets();
  syncMutatie({ actie: "upsert", set: { ...set } });
  if (info) {
    toon("ok", `✓ ${info.naam}${info.thema ? " — " + info.thema : ""}` +
      `${info.stukken != null ? ", " + getalNl(info.stukken) + " stukken" : ""}` +
      leeftijdMelding(beslissing, info) +
      `${info.foto_url ? "" : " (geen officiële foto in de catalogus, bestaande foto behouden)"}`);
    const metaEl = rij.querySelector(".kaart-meta span");
    if (metaEl) {
      const meta = [];
      if (set.leeftijd) meta.push(`Leeftijd ${set.leeftijd}`);
      if (set.stukken != null) meta.push(`${getalNl(set.stukken)} stukken`);
      if (set.thema) meta.push(set.thema);
      metaEl.textContent = meta.join(" · ");
    }
  } else if (catalogusFout) {
    toon("fout", "Nummer bewaard; de catalogus kon niet geladen worden (offline?).");
  } else {
    toon("fout", "Nummer bewaard, maar niet gevonden in de catalogus.");
  }
  werkVoortgangBij();
  volgende();
}
function koppelEvents() {
  const zoek = document.getElementById("zoek");
  zoek.addEventListener("input", () => {
    zoekterm = zoek.value;
    const pos = zoek.selectionStart;
    render();
    const nieuw = document.getElementById("zoek");
    nieuw.focus();
    try { nieuw.setSelectionRange(pos, pos); } catch (e) { /* type search */ }
  });
  document.getElementById("toevoeg-btn").addEventListener("click", () => {
    formulier = { id: null };
    verwijderZeker = false;
    laatsteKaartId = null;
    formulierFotoUrl = null;
    ontbrekendStatus = null;
    render();
    scrollNaar(document.getElementById("formulier-paneel"));
    document.getElementById("f-nummer").focus();
  });
  const nummersBtn = document.getElementById("nummers-btn");
  if (nummersBtn) nummersBtn.addEventListener("click", () => {
    scrollVoorModus = window.scrollY || 0;
    nummerModusIds = bezitZonderNummer().map((s) => s.id);
    nummerModus = true;
    formulier = null;
    render();
    window.scrollTo(0, 0);
    laadCatalogus().catch(() => { /* lookup meldt het zelf */ });
  });
  const bulkBtn = document.getElementById("bulk-btn");
  if (bulkBtn) bulkBtn.addEventListener("click", werkFotoLeeftijdBij);
  const bestelBtn = document.getElementById("bestel-btn");
  if (bestelBtn && !bestelBtn.disabled) bestelBtn.addEventListener("click", () => {
    scrollVoorModus = window.scrollY || 0;
    bestelModus = true;
    formulier = null;
    render();
    window.scrollTo(0, 0);
  });
  app.querySelectorAll("[data-filter]").forEach((b) =>
    b.addEventListener("click", () => { filter = b.dataset.filter; render(); }));
  document.getElementById("sortering").addEventListener("change", (e) => {
    sortering = e.target.value; render();
  });
  app.querySelectorAll(".kaart").forEach((kaart) => {
    const open = () => {
      formulier = { id: kaart.dataset.id };
      verwijderZeker = false;
      laatsteKaartId = kaart.dataset.id;
      const set = sets.find((s) => s.id === kaart.dataset.id);
      formulierFotoUrl = set ? (set.foto_url || null) : null;
      ontbrekendStatus = null;
      render();
      scrollNaar(document.getElementById("formulier-paneel"));
    };
    kaart.addEventListener("click", open);
    kaart.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") { e.preventDefault(); open(); }
    });
  });
  if (formulier) koppelFormulier();
}
function formulierFout(tekst) {
  const el = document.getElementById("f-fout");
  el.textContent = tekst;
  el.hidden = false;
  scrollNaar(el, "center");
}
function infoStatus(tekst, soort) {
  const el = document.getElementById("f-info-status");
  if (!el) return;
  el.textContent = tekst;
  el.className = "info-status" + (soort ? " " + soort : "");
  el.hidden = !tekst;
}
// Info uit de catalogus in de formuliervelden zetten. Lievens eigen naam
// wordt nooit overschreven; stukken en thema worden officieel en de foto
// wordt altijd de officiële catalogusfoto (uniform voor alle sets).
function vulInfoInFormulier(info) {
  const naamVeld = document.getElementById("f-naam");
  if (!naamVeld.value.trim() && info.naam) naamVeld.value = info.naam;
  if (info.stukken != null) document.getElementById("f-stukken").value = info.stukken;
  if (info.thema) document.getElementById("f-thema").value = info.thema;
  const leeftijdVeld = document.getElementById("f-leeftijd");
  const beslissing = leeftijdBeslissing(leeftijdVeld.value, info);
  leeftijdVeld.value = beslissing.waarde || "";
  if (info.foto_url) formulierFotoUrl = info.foto_url;
  werkFormulierFotoBij();
  return beslissing;
}
function gevondenTekst(info, beslissing) {
  return `Gevonden: ${info.naam}` +
    `${info.stukken != null ? " — " + getalNl(info.stukken) + " stukken" : ""}` +
    `${info.thema ? ", " + info.thema : ""}.` +
    leeftijdMelding(beslissing, info) +
    (info.foto_url
      ? " De officiële catalogusfoto wordt gebruikt."
      : " Geen officiële foto in de catalogus; de bestaande foto blijft staan.");
}
async function haalInfoInFormulier() {
  const knop = document.getElementById("f-haal-info");
  const nummer = document.getElementById("f-nummer").value.trim();
  if (!nummer) { infoStatus("Vul eerst een legonummer in.", "fout"); return; }
  knop.disabled = true;
  knop.textContent = "Bezig…";
  infoStatus("Info ophalen…", "bezig");
  try {
    const info = await haalSetInfoOp(nummer);
    if (!info) {
      infoStatus(`Nummer ${nummer} niet gevonden in de catalogus. ` +
        "Je kan de gegevens handmatig invullen.", "fout");
    } else {
      const beslissing = vulInfoInFormulier(info);
      infoStatus(gevondenTekst(info, beslissing), "ok");
    }
  } catch (e) {
    infoStatus("De catalogus kon niet geladen worden (offline?). " +
      "Handmatig invullen kan altijd.", "fout");
  } finally {
    knop.disabled = false;
    knop.textContent = "Haal info op";
  }
}
function sluitFormulier(terugNaarId) {
  formulier = null;
  verwijderZeker = false;
  render();
  const kaart = terugNaarId ? kaartElement(terugNaarId) : null;
  if (kaart) scrollNaar(kaart, "center");
}
/* ---------- Ontbrekende blokjes beheren in de geopende set ---------- */
// Alleen de sectie opnieuw renderen: het formulier blijft open en onbewaarde
// veldwijzigingen blijven staan. Kaart-aanduiding en bestellijst-knop achter
// het formulier werken meteen mee.
function renderOntbrekendSectie(set) {
  const oud = document.getElementById("ontbrekend-sectie");
  if (!oud) return;
  const houder = document.createElement("div");
  houder.innerHTML = ontbrekendSectieHtml(set);
  oud.replaceWith(houder.firstElementChild);
  koppelOntbrekendSectie(set);
  const kaart = kaartElement(set.id);
  if (kaart) {
    const meta = kaart.querySelector(".kaart-meta");
    if (meta) {
      let span = meta.querySelector(".meta-ontbrekend");
      const totaal = ontbrekendTotaal(set);
      if (totaal && !span) {
        span = document.createElement("span");
        span.className = "meta-ontbrekend";
        meta.appendChild(span);
      }
      if (span) {
        if (totaal) span.textContent = `🧩 ${totaal} ontbrekend`;
        else span.remove();
      }
    }
  }
  const bestelBtn = document.getElementById("bestel-btn");
  if (bestelBtn) {
    const houder2 = document.createElement("div");
    houder2.innerHTML = bestelKnopHtml();
    bestelBtn.replaceWith(houder2.firstElementChild);
    const nieuw = document.getElementById("bestel-btn");
    if (nieuw && !nieuw.disabled) nieuw.addEventListener("click", () => {
      scrollVoorModus = window.scrollY || 0;
      bestelModus = true;
      formulier = null;
      render();
      window.scrollTo(0, 0);
    });
  }
}
function koppelOntbrekendSectie(set) {
  const sectie = document.getElementById("ontbrekend-sectie");
  if (!sectie) return;
  sectie.querySelectorAll("[data-ontbrekend-actie]").forEach((b) =>
    b.addEventListener("click", () =>
      ontbrekendActie(set, b.dataset.ontbrekendActie, Number(b.dataset.index))));
  const voegToe = document.getElementById("o-voeg-toe");
  if (voegToe) voegToe.addEventListener("click", () => voegOntbrekendToe(set));
  const artikelVeld = document.getElementById("o-artikel");
  if (artikelVeld) artikelVeld.addEventListener("keydown", (e) => {
    if (e.key === "Enter") { e.preventDefault(); voegOntbrekendToe(set); }
  });
}
function ontbrekendActie(set, actie, index) {
  const item = (set.ontbrekend || [])[index];
  if (!item) return;
  if (actie === "plus") {
    item.aantal += 1;
    if (item.besteld) item.besteld = false; // extra stuk is nog niet besteld
    ontbrekendStatus = { soort: "ok", tekst: `${item.artikelnummer}: nu ${item.aantal}× ontbrekend.` };
  } else if (actie === "min") {
    item.aantal -= 1;
    if (item.aantal <= 0) {
      set.ontbrekend.splice(index, 1);
      ontbrekendStatus = { soort: "ok", tekst: `${item.artikelnummer} verwijderd uit de ontbrekende blokjes.` };
      toast(ontbrekendStatus.tekst);
    } else {
      ontbrekendStatus = { soort: "ok", tekst: `${item.artikelnummer}: nu ${item.aantal}× ontbrekend.` };
    }
  } else if (actie === "verwijder") {
    set.ontbrekend.splice(index, 1);
    ontbrekendStatus = { soort: "ok", tekst: `${item.artikelnummer} verwijderd uit de ontbrekende blokjes.` };
    toast(ontbrekendStatus.tekst);
  } else {
    return;
  }
  bewaarSetWijziging(set);
  renderOntbrekendSectie(set);
}
async function voegOntbrekendToe(set) {
  const knop = document.getElementById("o-voeg-toe");
  if (!knop || knop.disabled) return;
  const artikelnummer = document.getElementById("o-artikel").value.trim();
  const aantalTekst = document.getElementById("o-aantal").value.trim();
  const kleurInvoer = document.getElementById("o-kleur").value.trim();
  const aantal = aantalTekst === "" ? 1 : Number(aantalTekst);
  if (!artikelnummer) {
    ontbrekendStatus = { soort: "fout", tekst: "Vul eerst het artikelnummer van het blokje in." };
    renderOntbrekendSectie(set);
    document.getElementById("o-artikel").focus();
    return;
  }
  if (!/^[\dA-Za-z-]+$/.test(artikelnummer)) {
    ontbrekendStatus = { soort: "fout", tekst: "Een artikelnummer bevat alleen cijfers, letters en streepjes." };
    renderOntbrekendSectie(set);
    return;
  }
  if (!Number.isInteger(aantal) || aantal < 1) {
    ontbrekendStatus = { soort: "fout", tekst: "Aantal moet een heel getal van 1 of meer zijn." };
    renderOntbrekendSectie(set);
    return;
  }
  knop.disabled = true;
  knop.textContent = "Bezig…";
  let info = null, catalogusFout = false;
  try { info = await haalOnderdeelInfoOp(artikelnummer); } catch (e) { catalogusFout = true; }
  // Elementnummer bepaalt de kleur; anders telt wat Lieven zelf invulde.
  const kleur = info && info.soort === "element" && info.kleur
    ? info.kleur : kleurInvoer;
  const naam = info ? info.naam : "";
  if (!Array.isArray(set.ontbrekend)) set.ontbrekend = [];
  const bestaand = set.ontbrekend.find((item) =>
    item.artikelnummer.toLowerCase() === artikelnummer.toLowerCase() &&
    (item.kleur || "").toLowerCase() === kleur.toLowerCase());
  if (bestaand) {
    bestaand.aantal += aantal;
    if (!bestaand.naam && naam) bestaand.naam = naam;
    if (bestaand.besteld) bestaand.besteld = false;
  } else {
    set.ontbrekend.push({ artikelnummer, naam, kleur, aantal, besteld: false });
  }
  bewaarSetWijziging(set);
  const totaalNu = bestaand ? bestaand.aantal : aantal;
  if (info) {
    ontbrekendStatus = { soort: "ok", tekst:
      `✓ ${artikelnummer} — ${info.naam}${kleur ? ", " + kleur : ", kleur niet opgegeven"}` +
      `${bestaand ? ` — stond er al, nu ${totaalNu}×` : ` — ${aantal}× toegevoegd`}.` };
  } else if (catalogusFout) {
    ontbrekendStatus = { soort: "fout", tekst:
      `${artikelnummer} bewaard (${totaalNu}×), maar de onderdelen-catalogus kon niet geladen worden (offline?). Naam en kleur zijn niet aangevuld.` };
  } else {
    ontbrekendStatus = { soort: "fout", tekst:
      `${artikelnummer} bewaard (${totaalNu}×), maar niet gevonden in de onderdelen-catalogus. ` +
      "Controleer het nummer; het blokje staat wel op de bestellijst." };
  }
  toast(ontbrekendStatus.tekst);
  renderOntbrekendSectie(set);
  const artikelVeld = document.getElementById("o-artikel");
  if (artikelVeld) artikelVeld.focus();
}
function koppelFormulier() {
  document.getElementById("f-haal-info").addEventListener("click", haalInfoInFormulier);
  if (formulier && formulier.id) {
    const set = sets.find((s) => s.id === formulier.id);
    if (set) koppelOntbrekendSectie(set);
  }
  document.getElementById("f-nummer").addEventListener("keydown", (e) => {
    if (e.key === "Enter") { e.preventDefault(); haalInfoInFormulier(); }
  });
  const soldBtn = document.getElementById("f-sold");
  if (soldBtn) soldBtn.addEventListener("click", () => wisselSold(formulier.id));
  const teKoopBtn = document.getElementById("f-te-koop");
  if (teKoopBtn) teKoopBtn.addEventListener("click", () => wisselTeKoop(formulier.id));
  document.getElementById("f-annuleer").addEventListener("click", () => {
    sluitFormulier(laatsteKaartId);
  });
  document.getElementById("f-bewaar").addEventListener("click", bewaarFormulier);
  const verwijderBtn = document.getElementById("f-verwijder");
  if (verwijderBtn) verwijderBtn.addEventListener("click", () => {
    if (!verwijderZeker) {
      // Alleen de knop zelf omzetten; geen rerender die veldwijzigingen wist.
      verwijderZeker = true;
      verwijderBtn.textContent = "Zeker verwijderen?";
      verwijderBtn.classList.add("zeker");
      return;
    }
    verwijderSet(formulier.id);
  });
}
async function bewaarFormulier() {
  const bewaarBtn = document.getElementById("f-bewaar");
  if (bewaarBtn.disabled) return;
  let nummer = document.getElementById("f-nummer").value.trim();
  let naam = document.getElementById("f-naam").value.trim();
  let stukkenTekst = document.getElementById("f-stukken").value.trim();
  let leeftijd = document.getElementById("f-leeftijd").value.trim();
  let thema = document.getElementById("f-thema").value.trim();
  const bestaand = formulier.id ? sets.find((s) => s.id === formulier.id) : null;

  if (!nummer && !naam) return formulierFout("Vul minstens een legonummer of een naam in.");
  if (nummer && !/^[\dA-Za-z-]+$/.test(nummer))
    return formulierFout("Het legonummer mag alleen cijfers, letters en streepjes bevatten.");

  // Alleen een nummer (of naam/stukken nog leeg): de app haalt zelf de
  // info op en vult alles in voor er bewaard wordt.
  let infoMelding = "";
  if (nummer && (!naam || !stukkenTekst || !leeftijd)) {
    const oudeTekst = bewaarBtn.textContent;
    bewaarBtn.disabled = true;
    bewaarBtn.textContent = "Info ophalen…";
    infoStatus("Info ophalen…", "bezig");
    let info = null, catalogusFout = false;
    try { info = await haalSetInfoOp(nummer); } catch (e) { catalogusFout = true; }
    bewaarBtn.disabled = false;
    bewaarBtn.textContent = oudeTekst;
    if (info) {
      const beslissing = vulInfoInFormulier(info);
      naam = document.getElementById("f-naam").value.trim();
      stukkenTekst = document.getElementById("f-stukken").value.trim();
      thema = document.getElementById("f-thema").value.trim();
      leeftijd = document.getElementById("f-leeftijd").value.trim();
      infoStatus(gevondenTekst(info, beslissing), "ok");
    } else if (!naam) {
      // Zonder naam en zonder catalogusinfo niet stil een lege set bewaren.
      infoStatus("", "");
      return formulierFout(catalogusFout
        ? "De catalogus kon niet geladen worden (offline?). Vul de naam handmatig in om toch te bewaren."
        : `Nummer ${nummer} niet gevonden in de catalogus. Vul de naam handmatig in om toch te bewaren.`);
    } else {
      infoMelding = catalogusFout
        ? " Catalogus niet geladen, dus geen info aangevuld."
        : ` Nummer ${nummer} staat niet in de catalogus, dus geen info aangevuld.`;
      infoStatus("", "");
    }
  }

  let stukken = null;
  if (stukkenTekst) {
    stukken = Number(stukkenTekst);
    if (!Number.isInteger(stukken) || stukken < 0)
      return formulierFout("Aantal stukken moet een heel getal van 0 of meer zijn.");
  }

  const set = bestaand || {
    id: nieuweId(), foto: null, sold: false, te_koop: false, ontbrekend: []
  };
  Object.assign(set, {
    nummer: nummer || null, naam, leeftijd: leeftijd || null, stukken,
    thema: thema || null,
    foto_url: formulierFotoUrl || null, updated_at: new Date().toISOString()
  });
  normaliseerSet(set);
  if (!bestaand) sets.push(set);
  bewaarSets();
  syncMutatie({ actie: "upsert", set: { ...set } });
  sluitFormulier(set.id);
  toast((bestaand ? `“${titelVan(set)}” bewaard.` : `“${titelVan(set)}” toegevoegd aan je collectie.`) + infoMelding);
}
// Status-toggles vanuit het formulier: meteen bewaren + syncen, knoppen
// zichtbaar omflippen, formulier open laten staan (onbewaarde wijzigingen
// blijven). SOLD wist te koop; te koop op een SOLD-set zet hem terug in bezit.
function werkStatusDomBij(set) {
  const soldKnop = document.getElementById("f-sold");
  if (soldKnop) {
    soldKnop.classList.toggle("is-sold", set.sold);
    soldKnop.setAttribute("aria-pressed", set.sold ? "true" : "false");
    soldKnop.textContent = set.sold ? "SOLD ✓ — terug in bezit" : "Markeer als SOLD";
  }
  const teKoopKnop = document.getElementById("f-te-koop");
  if (teKoopKnop) {
    const actief = !!set.te_koop && !set.sold;
    teKoopKnop.classList.toggle("is-te-koop", actief);
    teKoopKnop.setAttribute("aria-pressed", actief ? "true" : "false");
    teKoopKnop.textContent = actief ? "TE KOOP ✓ — niet meer te koop" : "Markeer als te koop";
  }
  // Grote foto in het formulier: badges en verkocht-stand meteen mee.
  const groteFoto = document.getElementById("formulier-foto-wrap");
  if (groteFoto) groteFoto.classList.toggle("verkocht", set.sold);
  // Kaart, statistieken en filtertellers achter het formulier meteen bijwerken.
  const kaart = kaartElement(set.id);
  const zetBadges = (wrap) => {
    if (!wrap) return;
    const zetBadge = (klasse, tekst, tonen) => {
      const badge = wrap.querySelector("." + klasse);
      if (tonen && !badge) {
        const span = document.createElement("span");
        span.className = klasse;
        span.textContent = tekst;
        wrap.appendChild(span);
      } else if (!tonen && badge) badge.remove();
    };
    zetBadge("sold-badge", "SOLD", set.sold);
    zetBadge("te-koop-badge", "TE KOOP", !!set.te_koop && !set.sold);
  };
  zetBadges(groteFoto);
  if (kaart) {
    kaart.classList.toggle("verkocht", set.sold);
    zetBadges(kaart.querySelector(".foto-wrap"));
  }
  const stats = statistieken();
  const getallen = app.querySelectorAll(".stat .getal");
  if (getallen.length === 3) {
    getallen[0].textContent = getalNl(stats.bezit);
    getallen[1].textContent = getalNl(stats.stukken);
    getallen[2].textContent = getalNl(stats.sold);
  }
  const tellers = { alles: sets.length, bezit: stats.bezit, tekoop: stats.teKoop, sold: stats.sold };
  app.querySelectorAll(".chip").forEach((chip) => {
    const aantal = chip.querySelector(".aantal");
    if (aantal && chip.dataset.filter in tellers)
      aantal.textContent = tellers[chip.dataset.filter];
  });
}
function bewaarStatus(set) {
  set.updated_at = new Date().toISOString();
  normaliseerSet(set);
  bewaarSets();
  syncMutatie({ actie: "upsert", set: { ...set } });
  werkStatusDomBij(set);
}
function wisselSold(id) {
  const set = sets.find((s) => s.id === id);
  if (!set) return;
  set.sold = !set.sold; // geen verkoopdatum: die wordt niet bijgehouden
  if (set.sold) set.te_koop = false;
  bewaarStatus(set);
  toast(set.sold
    ? `“${titelVan(set)}” gemarkeerd als SOLD.`
    : `“${titelVan(set)}” staat weer in je bezit.`);
}
function wisselTeKoop(id) {
  const set = sets.find((s) => s.id === id);
  if (!set) return;
  set.te_koop = !(set.te_koop && !set.sold);
  if (set.te_koop && set.sold) set.sold = false;
  bewaarStatus(set);
  toast(set.te_koop
    ? `“${titelVan(set)}” staat nu te koop.`
    : `“${titelVan(set)}” staat niet meer te koop.`);
}
function verwijderSet(id) {
  const set = sets.find((s) => s.id === id);
  sets = sets.filter((s) => s.id !== id);
  bewaarSets();
  const verwijderd = laadJson(VERWIJDERD_SLEUTEL, []);
  if (!verwijderd.includes(id)) {
    verwijderd.push(id);
    localStorage.setItem(VERWIJDERD_SLEUTEL, JSON.stringify(verwijderd));
  }
  syncMutatie({ actie: "verwijder", id });
  sluitFormulier(null);
  toast(set ? `“${titelVan(set)}” verwijderd.` : "Set verwijderd.");
}

/* ---------- Bulk: sets als te koop markeren op nummer ---------- */
// Nummers plakken (één per regel of komma-gescheiden) en in één keer als
// te koop markeren. Match op basisnummer (variant na het streepje telt
// niet mee); zelfde wederzijdse uitsluiting als de toggle in de set.
function basisNummer(nummer) {
  return String(nummer || "").trim().toLowerCase().replace(/-\d+$/, "");
}
function markeerTeKoopBulk() {
  const veld = document.getElementById("te-koop-nummers");
  const meldingEl = document.getElementById("te-koop-melding");
  const knop = document.getElementById("te-koop-markeer");
  if (!veld || !meldingEl || (knop && knop.disabled)) return;
  const toon = (tekst, soort) => {
    meldingEl.textContent = tekst;
    meldingEl.className = "backup-melding" + (soort === "fout" ? " fout" : "");
    meldingEl.hidden = false;
  };
  if (formulier) {
    toon("Sluit eerst de geopende set, dan kan het markeren draaien.", "fout");
    scrollNaar(document.getElementById("formulier-paneel"));
    return;
  }
  const tokens = veld.value.split(/[\s,;]+/).map((t) => t.trim()).filter(Boolean);
  const nummers = [...new Set(tokens.map(basisNummer))];
  if (!nummers.length) {
    toon("Plak eerst één of meer setnummers in het tekstvak.", "fout");
    veld.focus();
    return;
  }
  const ongeldig = nummers.filter((n) => !/^[\dA-Za-z-]+$/.test(n));
  if (ongeldig.length) {
    toon(`Deze invoer klopt niet als setnummer: ${ongeldig.join(", ")}. Er is niets gemarkeerd.`, "fout");
    return;
  }
  if (knop) knop.disabled = true;
  const scroll = window.scrollY || 0;
  let gemarkeerd = 0, alTeKoop = 0;
  const nietGevonden = [];
  const gewijzigd = [];
  for (const nummer of nummers) {
    const treffers = sets.filter((set) => basisNummer(set.nummer) === nummer);
    if (!treffers.length) {
      nietGevonden.push(nummer);
      continue;
    }
    for (const set of treffers) {
      if (set.te_koop && !set.sold) {
        alTeKoop++;
      } else {
        set.te_koop = true;
        set.sold = false;
        gemarkeerd++;
        gewijzigd.push(set);
      }
    }
  }
  for (const set of gewijzigd) {
    set.updated_at = new Date().toISOString();
    normaliseerSet(set);
    syncMutatie({ actie: "upsert", set: { ...set } });
  }
  if (gewijzigd.length) bewaarSets();
  const delen = [
    `${gemarkeerd} ${gemarkeerd === 1 ? "set" : "sets"} als te koop gemarkeerd.`
  ];
  if (alTeKoop)
    delen.push(`${alTeKoop} ${alTeKoop === 1 ? "stond" : "stonden"} al te koop.`);
  if (nietGevonden.length)
    delen.push(`Niet in je collectie gevonden: ${nietGevonden.join(", ")}.`);
  toon(delen.join(" "), nietGevonden.length ? "fout" : "ok");
  if (gemarkeerd + alTeKoop > 0) veld.value = "";
  if (knop) knop.disabled = false;
  render();
  window.scrollTo(0, scroll);
  toast(delen[0]);
}
document.getElementById("te-koop-markeer")
  .addEventListener("click", markeerTeKoopBulk);

/* ---------- Versiecontrole ---------- */
function versieNieuwER(a, b) {
  const pa = String(a).split(".").map(Number), pb = String(b).split(".").map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0);
  }
  return false;
}
async function controleerVersie() {
  try {
    const antwoord = await fetch("versie.json?cb=" + Date.now(), { cache: "no-store" });
    if (!antwoord.ok) return;
    const data = await antwoord.json();
    if (data.versie && versieNieuwER(data.versie, APP_VERSIE)) {
      document.getElementById("update-banner").hidden = false;
    }
  } catch (e) { /* offline: geen melding */ }
}
document.getElementById("versie").textContent = "Lego v" + APP_VERSIE;
document.getElementById("update-btn").addEventListener("click", () => location.reload());
document.getElementById("update-close").addEventListener("click", () => {
  document.getElementById("update-banner").hidden = true;
});

/* ---------- Back-up export/import ---------- */
function backupMelding(tekst, soort) {
  const el = document.getElementById("backup-melding");
  el.textContent = tekst;
  el.classList.toggle("fout", soort === "fout");
  el.hidden = false;
}
document.getElementById("backup-export").addEventListener("click", () => {
  const data = {
    app: "lego", versie: APP_VERSIE, geexporteerd_op: new Date().toISOString(),
    sets
  };
  const blob = new Blob([JSON.stringify(data, null, 1)], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = "lego-backup-" + vandaagIso() + ".json";
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  backupMelding(`Back-up gedownload met ${sets.length} sets.`);
});
const backupBestand = document.getElementById("backup-bestand");
document.getElementById("backup-import").addEventListener("click", () => backupBestand.click());
backupBestand.addEventListener("change", async () => {
  const bestand = backupBestand.files && backupBestand.files[0];
  backupBestand.value = "";
  if (!bestand) return;
  try {
    const data = JSON.parse(await bestand.text());
    const lijst = Array.isArray(data) ? data : data.sets;
    if (!Array.isArray(lijst) || !lijst.every((s) => s && s.id && ("naam" in s || "nummer" in s)))
      throw new Error("geen geldige Lego-back-up");
    let nieuw = 0, bijgewerkt = 0;
    for (const s of lijst) {
      normaliseerSet(s);
      const bestaand = sets.find((x) => x.id === s.id);
      if (!bestaand) { sets.push(s); nieuw++; syncMutatie({ actie: "upsert", set: { ...s } }); }
      else if (String(s.updated_at || "") > String(bestaand.updated_at || "")) {
        Object.assign(bestaand, s); bijgewerkt++;
        syncMutatie({ actie: "upsert", set: { ...bestaand } });
      }
    }
    bewaarSets();
    render();
    backupMelding(`Import klaar: ${nieuw} nieuwe sets, ${bijgewerkt} bijgewerkt, ` +
      `${lijst.length - nieuw - bijgewerkt} al aanwezig. Niets verwijderd.`);
  } catch (e) {
    backupMelding("Import mislukt: dit bestand is geen geldige Lego-back-up. Er is niets gewijzigd.", "fout");
  }
});

/* ---------- Sync (Supabase) ---------- */
function laadWachtrij() {
  const w = laadJson(WACHTRIJ_SLEUTEL, []);
  return Array.isArray(w) ? w : [];
}
function bewaarWachtrij(w) { localStorage.setItem(WACHTRIJ_SLEUTEL, JSON.stringify(w)); }
function syncIsActief() {
  return !!syncGebruiker || localStorage.getItem(SYNC_ACTIEF_SLEUTEL) === "1";
}
function syncMutatie(op) {
  if (!syncIsActief()) return;
  const w = laadWachtrij();
  w.push(op);
  bewaarWachtrij(w);
  if (syncGebruiker) syncNu(true);
}
function maakSyncClient() {
  if (syncClient) return syncClient;
  if (!window.supabase || !window.supabase.createClient) return null;
  syncClient = window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY);
  return syncClient;
}
function syncStatus(tekst, soort) {
  const el = document.getElementById("sync-status");
  if (!el) return;
  el.textContent = tekst;
  el.classList.toggle("fout", soort === "fout");
  el.hidden = false;
}
function syncUiBijwerken() {
  const form = document.getElementById("sync-login");
  const uit = document.getElementById("sync-ingelogd");
  if (!form || !uit) return;
  form.hidden = !!syncGebruiker;
  uit.hidden = !syncGebruiker;
  if (syncGebruiker)
    document.getElementById("sync-email-ingelogd").textContent = syncGebruiker.email || "";
}
function tabellenOntbreken(error) {
  const m = String((error && error.message) || error || "").toLowerCase();
  return (error && (error.code === "42P01" || error.code === "PGRST205")) ||
    m.includes("does not exist") || m.includes("could not find the table") ||
    m.includes("schema cache");
}
function naarRij(s) {
  return {
    id: s.id, nummer: s.nummer || null, naam: s.naam || "",
    leeftijd: s.leeftijd || null,
    stukken: s.stukken == null ? null : Number(s.stukken),
    thema: s.thema || null, foto: s.foto || null, foto_url: s.foto_url || null,
    sold: !!s.sold,
    te_koop: !!s.te_koop && !s.sold,
    ontbrekend: normaliseerOntbrekend(s.ontbrekend || []),
    // Kolommen blijven bestaan maar worden niet meer gebruikt.
    aankoopdatum: null, sold_datum: null, prijs: null,
    updated_at: s.updated_at || new Date().toISOString(),
    aangemaakt_door: syncGebruiker ? syncGebruiker.id : null
  };
}
function vanRij(r) {
  return {
    id: r.id, nummer: r.nummer, naam: r.naam || "", leeftijd: r.leeftijd,
    stukken: r.stukken, thema: r.thema, foto: r.foto, foto_url: r.foto_url,
    sold: !!r.sold,
    // undefined als de cloud-kolom nog niet bestaat: pasCloudToe behoudt
    // dan de lokale waarde in plaats van ze te wissen.
    te_koop: "te_koop" in r ? !!r.te_koop && !r.sold : undefined,
    ontbrekend: "ontbrekend" in r ? normaliseerOntbrekend(r.ontbrekend || []) : undefined,
    updated_at: r.updated_at
  };
}
function isKolomFout(error, veld) {
  const m = String((error && error.message) || error || "").toLowerCase();
  return m.includes(veld) &&
    (m.includes("schema cache") || m.includes("column") || m.includes("does not exist"));
}
// Upsert die niet breekt zolang een optionele kolom (te_koop, ontbrekend)
// in Supabase nog ontbreekt: opnieuw proberen zonder dat veld, de rest
// synct gewoon door. Elke poging probeert eerst mét alle velden, zodat het
// vanzelf weer volledig synct zodra Lieven de SQL gedraaid heeft.
async function upsertRijen(client, rijen) {
  const alsLijst = Array.isArray(rijen);
  let huidig = alsLijst ? rijen : [rijen];
  const gestript = new Set();
  while (true) {
    const r = await client.from("lego_sets")
      .upsert(alsLijst ? huidig : huidig[0], { onConflict: "id" });
    if (!r.error) {
      for (const kolom of OPTIONELE_KOLOMMEN)
        if (!gestript.has(kolom.veld)) kolomOntbreekt[kolom.veld] = false;
      return;
    }
    const ontbrekend = OPTIONELE_KOLOMMEN.find((kolom) =>
      !gestript.has(kolom.veld) && isKolomFout(r.error, kolom.veld));
    if (!ontbrekend) throw r.error;
    gestript.add(ontbrekend.veld);
    kolomOntbreekt[ontbrekend.veld] = true;
    huidig = huidig.map((rij) => {
      const kopie = { ...rij };
      delete kopie[ontbrekend.veld];
      return kopie;
    });
  }
}
async function voerOpUit(client, op) {
  if (op.actie === "upsert") {
    await upsertRijen(client, naarRij(op.set));
  } else if (op.actie === "verwijder") {
    const r = await client.from("lego_sets").delete().eq("id", op.id);
    if (r.error) throw r.error;
  }
}
// Eerste sync op dit toestel: lokaal + cloud samenvoegen (union op id,
// nieuwste updated_at wint), zodat niets verloren gaat en er geen
// dubbels ontstaan. Lokaal verwijderde sets worden ook in de cloud
// verwijderd in plaats van terug te komen.
async function eersteMerge(client, cloudSets) {
  const verwijderd = new Set(laadJson(VERWIJDERD_SLEUTEL, []));
  for (const id of verwijderd) {
    if (cloudSets.some((s) => s.id === id)) {
      const r = await client.from("lego_sets").delete().eq("id", id);
      if (r.error) throw r.error;
      cloudSets = cloudSets.filter((s) => s.id !== id);
    }
  }
  const cloudPerId = new Map(cloudSets.map((s) => [s.id, s]));
  const uploaden = [];
  for (const s of sets) {
    const cloud = cloudPerId.get(s.id);
    if (!cloud || String(s.updated_at || "") > String(cloud.updated_at || ""))
      uploaden.push(naarRij(s));
  }
  if (uploaden.length) {
    await upsertRijen(client, uploaden);
    for (const rij of uploaden) cloudPerId.set(rij.id, vanRij(rij));
  }
  localStorage.setItem(EERSTE_SYNC_SLEUTEL, "1");
  return [...cloudPerId.values()];
}
function pasCloudToe(cloudSets) {
  // Cloud zonder optionele kolom: lokale waarden per id behouden.
  const lokaalPerId = new Map(sets.map((s) => [s.id, s]));
  for (const s of cloudSets) {
    const lokaal = lokaalPerId.get(s.id);
    if (s.te_koop === undefined)
      s.te_koop = lokaal ? !!lokaal.te_koop && !s.sold : false;
    if (s.ontbrekend === undefined)
      s.ontbrekend = lokaal ? normaliseerOntbrekend(lokaal.ontbrekend || []) : [];
    normaliseerSet(s);
  }
  const veranderd = JSON.stringify(sets) !== JSON.stringify(cloudSets);
  sets = cloudSets;
  bewaarSets();
  return veranderd;
}
async function syncNu(forceer = false) {
  if (!syncGebruiker) return;
  if (syncBezig) { syncOpnieuw = true; return; }
  if (!forceer && Date.now() - laatsteSync < 3000) return;
  const client = maakSyncClient();
  if (!client) {
    syncStatus("Sync niet beschikbaar: Supabase kon niet geladen worden. Je collectie staat veilig op dit toestel.", "fout");
    return;
  }
  syncBezig = true;
  syncStatus("Syncen…");
  let gelukt = false;
  try {
    while (true) {
      const w = laadWachtrij();
      if (!w.length) break;
      const op = w[0];
      await voerOpUit(client, op);
      const huidig = laadWachtrij();
      const i = huidig.findIndex((o) => JSON.stringify(o) === JSON.stringify(op));
      if (i !== -1) huidig.splice(i, 1);
      bewaarWachtrij(huidig);
    }
    const res = await client.from("lego_sets").select("*");
    if (res.error) throw res.error;
    if (res.data && res.data.length) {
      for (const kolom of OPTIONELE_KOLOMMEN)
        kolomOntbreekt[kolom.veld] = !(kolom.veld in res.data[0]);
    }
    let cloudSets = (res.data || []).map(vanRij);
    if (localStorage.getItem(EERSTE_SYNC_SLEUTEL) !== "1")
      cloudSets = await eersteMerge(client, cloudSets);
    if (laadWachtrij().length) {
      syncOpnieuw = true;
    } else {
      const veranderd = pasCloudToe(cloudSets);
      const actief = document.activeElement;
      const aanHetTypen = actief && ["INPUT", "TEXTAREA", "SELECT"].includes(actief.tagName);
      if (veranderd && !aanHetTypen && !formulier && !nummerModus && !bestelModus) render();
    }
    laatsteSync = Date.now();
    gelukt = true;
    const tijd = new Date().toLocaleTimeString("nl-BE", { hour: "2-digit", minute: "2-digit" });
    const ontbrekendeKolommen = OPTIONELE_KOLOMMEN.filter((k) => kolomOntbreekt[k.veld]);
    if (ontbrekendeKolommen.length) {
      syncStatus(`Ingelogd als ${syncGebruiker.email} — sync aan, laatst gesynct om ${tijd}. ` +
        "Let op: " + ontbrekendeKolommen.map((k) => k.label).join(" en ") +
        " synct nog niet mee over je toestellen. Draai één keer " +
        ontbrekendeKolommen.map((k) => k.sql).join(" en ") +
        " in de SQL Editor van het Vocabulaire-project. Lokaal werkt alles gewoon.", "fout");
    } else {
      syncStatus(`Ingelogd als ${syncGebruiker.email} — sync aan. Laatst gesynct om ${tijd}.`);
    }
  } catch (e) {
    if (tabellenOntbreken(e)) {
      syncStatus(`Ingelogd als ${syncGebruiker.email}, maar de sync-tabel ontbreekt nog in Supabase. ` +
        "Draai eerst supabase-lego.sql in de SQL Editor van het Vocabulaire-project. " +
        "Tot dan staat je collectie alleen op dit toestel.", "fout");
    } else {
      syncStatus("Sync mislukt: " + ((e && e.message) || "geen verbinding") +
        ". Je wijzigingen staan veilig op dit toestel en worden automatisch opnieuw geprobeerd.", "fout");
    }
  } finally {
    syncBezig = false;
    if (gelukt && syncOpnieuw) { syncOpnieuw = false; syncNu(true); }
    else syncOpnieuw = false;
  }
}
function vertaalAuthFout(error) {
  const m = String((error && error.message) || "").toLowerCase();
  if (m.includes("invalid login credentials")) return "e-mailadres of wachtwoord klopt niet.";
  if (m.includes("email not confirmed")) return "dit e-mailadres is nog niet bevestigd.";
  return (error && error.message) || "onbekende fout.";
}
async function syncInloggen() {
  const client = maakSyncClient();
  if (!client) {
    syncStatus("Sync niet beschikbaar: Supabase kon niet geladen worden. Probeer opnieuw met verbinding.", "fout");
    return;
  }
  const email = document.getElementById("sync-email").value.trim();
  const wachtwoord = document.getElementById("sync-wachtwoord").value;
  if (!email || !wachtwoord) {
    syncStatus("Vul je e-mailadres en wachtwoord in.", "fout");
    return;
  }
  syncStatus("Inloggen…");
  const { data, error } = await client.auth.signInWithPassword({ email, password: wachtwoord });
  if (error) {
    syncStatus("Inloggen mislukt: " + vertaalAuthFout(error), "fout");
    return;
  }
  document.getElementById("sync-wachtwoord").value = "";
  syncGebruiker = data.user;
  localStorage.setItem(SYNC_ACTIEF_SLEUTEL, "1");
  syncUiBijwerken();
  syncNu(true);
}
async function syncUitloggen() {
  const client = maakSyncClient();
  if (client) { try { await client.auth.signOut(); } catch (e) { /* lokaal toch uitloggen */ } }
  syncGebruiker = null;
  syncUiBijwerken();
  syncStatus("Uitgelogd — collectie alleen op dit toestel. Log in om automatisch te syncen over je toestellen.");
}
async function syncStart() {
  const client = maakSyncClient();
  if (!client) {
    syncStatus("Sync niet beschikbaar: Supabase kon niet geladen worden (offline?). Je collectie staat op dit toestel.", "fout");
    syncUiBijwerken();
    return;
  }
  try {
    const { data } = await client.auth.getSession();
    syncGebruiker = (data && data.session && data.session.user) || null;
  } catch (e) { syncGebruiker = null; }
  syncUiBijwerken();
  if (syncGebruiker) {
    localStorage.setItem(SYNC_ACTIEF_SLEUTEL, "1");
    syncNu(true);
  } else {
    syncStatus("Niet ingelogd — collectie alleen op dit toestel. Log in om automatisch te syncen over je toestellen.");
  }
  client.auth.onAuthStateChange((event, session) => {
    const vorigeId = syncGebruiker && syncGebruiker.id;
    syncGebruiker = (session && session.user) || null;
    syncUiBijwerken();
    if (syncGebruiker && syncGebruiker.id !== vorigeId) {
      localStorage.setItem(SYNC_ACTIEF_SLEUTEL, "1");
      syncNu(true);
    } else if (!syncGebruiker) {
      syncStatus("Niet ingelogd — collectie alleen op dit toestel. Log in om automatisch te syncen over je toestellen.");
    }
  });
}
document.getElementById("sync-inloggen").addEventListener("click", syncInloggen);
document.getElementById("sync-uitloggen").addEventListener("click", syncUitloggen);
document.getElementById("sync-nu").addEventListener("click", () => syncNu(true));
document.getElementById("sync-wachtwoord").addEventListener("keydown", (e) => {
  if (e.key === "Enter") syncInloggen();
});
window.addEventListener("focus", () => { if (syncGebruiker) syncNu(); });
window.addEventListener("online", () => { if (syncGebruiker) syncNu(true); });
setInterval(() => {
  if (syncGebruiker && document.visibilityState === "visible") syncNu();
}, 60000);

/* ---------- Start ---------- */
async function start() {
  const lokaal = laadJson(SETS_SLEUTEL, null);
  if (Array.isArray(lokaal)) {
    sets = lokaal.map(normaliseerSet);
    bewaarSets();
  } else {
    try {
      const antwoord = await fetch("sets.json", { cache: "no-cache" });
      if (!antwoord.ok) throw new Error(antwoord.status);
      sets = (await antwoord.json()).map(normaliseerSet);
      bewaarSets();
      localStorage.setItem(SEED_SLEUTEL, "1");
    } catch (e) {
      app.innerHTML = `<h1>Lego</h1><p class="leeg">De collectie kon niet geladen worden.<br>Controleer je verbinding en <a href="">probeer opnieuw</a>.</p>`;
      return;
    }
  }
  render();
  controleerVersie();
  syncStart();
}
start();

if ("serviceWorker" in navigator && location.protocol.startsWith("http")) {
  navigator.serviceWorker.register("sw.js").catch(() => {});
}
