// Lego — Lievens collectie. Data lokaal in localStorage, gesynct via
// Supabase (project "Vocabulaire", tabel lego_sets) zodra ingelogd.
// Zelfde patronen als de Recepten-app: offline wachtrij, eerste merge
// als union, daarna cloud als bron van waarheid.
// Setinfo (naam/stukken/thema/foto) komt uit catalogus.json, gegenereerd
// uit Rebrickable's publieke catalogus-downloads (geen API-key in de app);
// zie README en ~/workspace/lego/genereer-catalogus.py om te verversen.
const APP_VERSIE = "1.1";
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
let sortering = "naam";
let formulier = null; // null | {id: string|null}  (id null = nieuwe set)
let verwijderZeker = false;
let laatsteKaartId = null; // kaart waaruit het formulier geopend werd
let nummerModus = false;
let nummerModusIds = []; // momentopname: sets in bezit zonder nummer bij openen
let nummerResultaten = {}; // id -> {soort, tekst} zichtbaar resultaat per rij
let scrollVoorModus = 0;
let catalogus = null;
let catalogusBelofte = null;
let teKoopKolomOntbreekt = false; // Supabase-kolom te_koop nog niet toegevoegd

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
function datumNl(iso) {
  if (!iso) return "";
  const d = new Date(iso + "T12:00:00");
  if (isNaN(d)) return iso;
  return d.toLocaleDateString("nl-BE", { day: "numeric", month: "long", year: "numeric" });
}
function getalNl(n) { return Number(n || 0).toLocaleString("nl-BE"); }
function prijsNl(p) {
  return "€ " + Number(p).toLocaleString("nl-BE", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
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
// Aankoopdatum wordt niet bijgehouden (Lieven, 27-12-2026): veld overal
// strippen, ook uit oude lokale data, back-ups en de cloud-rij.
function stripAankoopdatum(s) { if (s) delete s.aankoopdatum; return s; }
// Statuslogica: in bezit (eventueel te koop) óf SOLD, nooit beide.
function normaliseerSet(s) {
  if (!s) return s;
  stripAankoopdatum(s);
  s.te_koop = !!s.te_koop && !s.sold;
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
  const [naam, stukken, themaIndex, fotoPad] = cat.sets[sleutel];
  return {
    sleutel, naam: naam || "", stukken: stukken == null ? null : Number(stukken),
    thema: themaIndex == null ? null : (cat.themas[themaIndex] || null),
    foto_url: fotoPad ? "https://cdn.rebrickable.com/media/sets/" + fotoPad + ".jpg" : null
  };
}
async function haalSetInfoOp(nummer) {
  const cat = await laadCatalogus();
  return catalogusZoek(cat, nummer);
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
  else lijst.sort(opNaam);
  return lijst;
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
  if (s.prijs != null) meta.push(`<span>${prijsNl(s.prijs)}</span>`);
  // Geen knoppen op de kaart: aanklikken opent het formulier, daar staat
  // pas de SOLD-toggle. De SOLD-badge is status, geen knop.
  return `<article class="kaart${s.sold ? " verkocht" : ""}" data-id="${esc(s.id)}"
    role="button" tabindex="0" aria-label="Open ${esc(titelVan(s))}">
    <div class="foto-wrap">${fotoHtml(s)}${s.sold ? '<span class="sold-badge">SOLD</span>' : ""}${s.te_koop && !s.sold ? '<span class="te-koop-badge">TE KOOP</span>' : ""}</div>
    <div class="kaart-body">
      ${s.nummer ? `<div class="kaart-nummer">${esc(s.nummer)}</div>` : ""}
      <div class="kaart-titel">${esc(titelVan(s))}</div>
      <div class="kaart-meta">${meta.join("")}</div>
      ${s.sold && s.sold_datum ? `<div class="sold-datum">Verkocht op ${datumNl(s.sold_datum)}</div>` : ""}
    </div>
  </article>`;
}
function formulierHtml() {
  const bestaand = formulier && formulier.id
    ? sets.find((s) => s.id === formulier.id) : null;
  const s = bestaand || {
    nummer: "", naam: "", leeftijd: "", stukken: "", thema: "",
    prijs: "", foto_url: ""
  };
  return `<section class="formulier-paneel" id="formulier-paneel">
    <h2>${bestaand ? "Set bewerken" : "Set toevoegen"}</h2>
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
    <div class="veld-rij">
      <div class="veld">
        <label for="f-thema">Thema <span class="hint">(optioneel)</span></label>
        <input id="f-thema" type="text" autocomplete="off" value="${esc(s.thema || "")}" placeholder="bv. Technic">
      </div>
      <div class="veld">
        <label for="f-prijs">Prijs <span class="hint">(optioneel, €)</span></label>
        <input id="f-prijs" type="text" inputmode="decimal" autocomplete="off"
          value="${s.prijs == null ? "" : esc(String(s.prijs).replace(".", ","))}" placeholder="bv. 49,99">
      </div>
    </div>
    <div class="veld">
      <label for="f-foto-url">Foto-URL <span class="hint">(optioneel)</span></label>
      <input id="f-foto-url" type="url" autocomplete="off" value="${esc(s.foto_url || "")}" placeholder="https://…">
    </div>
    ${bestaand ? `<div class="sold-rij">
      <button type="button" class="te-koop-toggle-btn${bestaand.te_koop && !bestaand.sold ? " is-te-koop" : ""}" id="f-te-koop"
        aria-pressed="${bestaand.te_koop && !bestaand.sold ? "true" : "false"}">${bestaand.te_koop && !bestaand.sold ? "TE KOOP ✓ — niet meer te koop" : "Markeer als te koop"}</button>
      <button type="button" class="sold-toggle-btn${bestaand.sold ? " is-sold" : ""}" id="f-sold"
        aria-pressed="${bestaand.sold ? "true" : "false"}">${bestaand.sold ? "SOLD ✓ — terug in bezit" : "Markeer als SOLD"}</button>
      <span class="sold-datum" id="f-sold-datum">${bestaand.sold && bestaand.sold_datum ? "Verkocht op " + datumNl(bestaand.sold_datum) : ""}</span>
    </div>` : ""}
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
function render() {
  if (nummerModus) return renderNummerModus();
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
    <p class="subtitel">Vul per set het legonummer in. De app haalt er meteen thema en
      aantal stukken bij; naam en foto blijven zoals ze zijn. Bewaren gebeurt vanzelf
      zodra je het veld verlaat of op Enter drukt.</p>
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
  if (info) {
    if (!set.naam) set.naam = info.naam;
    if (info.stukken != null) set.stukken = info.stukken;
    if (info.thema) set.thema = info.thema;
  }
  set.updated_at = new Date().toISOString();
  normaliseerSet(set);
  bewaarSets();
  syncMutatie({ actie: "upsert", set: { ...set } });
  if (info) {
    toon("ok", `✓ ${info.naam}${info.thema ? " — " + info.thema : ""}` +
      `${info.stukken != null ? ", " + getalNl(info.stukken) + " stukken" : ""}`);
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
// en foto worden nooit overschreven; stukken en thema worden officieel.
function vulInfoInFormulier(info) {
  const naamVeld = document.getElementById("f-naam");
  const fotoVeld = document.getElementById("f-foto-url");
  const bestaand = formulier && formulier.id
    ? sets.find((s) => s.id === formulier.id) : null;
  if (!naamVeld.value.trim() && info.naam) naamVeld.value = info.naam;
  if (info.stukken != null) document.getElementById("f-stukken").value = info.stukken;
  if (info.thema) document.getElementById("f-thema").value = info.thema;
  if (!fotoVeld.value.trim() && !(bestaand && bestaand.foto) && info.foto_url)
    fotoVeld.value = info.foto_url;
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
      vulInfoInFormulier(info);
      infoStatus(`Gevonden: ${info.naam}` +
        `${info.stukken != null ? " — " + getalNl(info.stukken) + " stukken" : ""}` +
        `${info.thema ? ", " + info.thema : ""}.`, "ok");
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
function koppelFormulier() {
  document.getElementById("f-haal-info").addEventListener("click", haalInfoInFormulier);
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
  const leeftijd = document.getElementById("f-leeftijd").value.trim();
  let thema = document.getElementById("f-thema").value.trim();
  const prijsTekst = document.getElementById("f-prijs").value.trim().replace(",", ".");
  let fotoUrl = document.getElementById("f-foto-url").value.trim();
  const bestaand = formulier.id ? sets.find((s) => s.id === formulier.id) : null;

  if (!nummer && !naam) return formulierFout("Vul minstens een legonummer of een naam in.");
  if (nummer && !/^[\dA-Za-z-]+$/.test(nummer))
    return formulierFout("Het legonummer mag alleen cijfers, letters en streepjes bevatten.");
  let prijs = null;
  if (prijsTekst) {
    prijs = Number(prijsTekst);
    if (isNaN(prijs) || prijs < 0)
      return formulierFout("Prijs moet een getal zijn, bv. 49,99.");
    prijs = Math.round(prijs * 100) / 100;
  }
  if (fotoUrl && !/^https?:\/\//i.test(fotoUrl))
    return formulierFout("De foto-URL moet met http:// of https:// beginnen.");

  // Alleen een nummer (of naam/stukken nog leeg): de app haalt zelf de
  // info op en vult alles in voor er bewaard wordt.
  let infoMelding = "";
  if (nummer && (!naam || !stukkenTekst)) {
    const oudeTekst = bewaarBtn.textContent;
    bewaarBtn.disabled = true;
    bewaarBtn.textContent = "Info ophalen…";
    infoStatus("Info ophalen…", "bezig");
    let info = null, catalogusFout = false;
    try { info = await haalSetInfoOp(nummer); } catch (e) { catalogusFout = true; }
    bewaarBtn.disabled = false;
    bewaarBtn.textContent = oudeTekst;
    if (info) {
      vulInfoInFormulier(info);
      naam = document.getElementById("f-naam").value.trim();
      stukkenTekst = document.getElementById("f-stukken").value.trim();
      thema = document.getElementById("f-thema").value.trim();
      fotoUrl = document.getElementById("f-foto-url").value.trim();
      infoStatus(`Gevonden: ${info.naam}` +
        `${info.stukken != null ? " — " + getalNl(info.stukken) + " stukken" : ""}` +
        `${info.thema ? ", " + info.thema : ""}.`, "ok");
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
    id: nieuweId(), foto: null, sold: false, sold_datum: null, te_koop: false
  };
  Object.assign(set, {
    nummer: nummer || null, naam, leeftijd: leeftijd || null, stukken,
    thema: thema || null, prijs,
    foto_url: fotoUrl || null, updated_at: new Date().toISOString()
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
  const datumEl = document.getElementById("f-sold-datum");
  if (datumEl) datumEl.textContent =
    set.sold && set.sold_datum ? "Verkocht op " + datumNl(set.sold_datum) : "";
  // Kaart, statistieken en filtertellers achter het formulier meteen bijwerken.
  const kaart = kaartElement(set.id);
  if (kaart) {
    kaart.classList.toggle("verkocht", set.sold);
    const wrap = kaart.querySelector(".foto-wrap");
    if (wrap) {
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
    }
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
  set.sold = !set.sold;
  set.sold_datum = set.sold ? vandaagIso() : null;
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
  if (set.te_koop && set.sold) {
    set.sold = false;
    set.sold_datum = null;
  }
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
    sold: !!s.sold, sold_datum: s.sold_datum || null,
    te_koop: !!s.te_koop && !s.sold,
    aankoopdatum: null, // kolom blijft bestaan maar wordt niet meer gebruikt
    prijs: s.prijs == null ? null : Number(s.prijs),
    updated_at: s.updated_at || new Date().toISOString(),
    aangemaakt_door: syncGebruiker ? syncGebruiker.id : null
  };
}
function vanRij(r) {
  return {
    id: r.id, nummer: r.nummer, naam: r.naam || "", leeftijd: r.leeftijd,
    stukken: r.stukken, thema: r.thema, foto: r.foto, foto_url: r.foto_url,
    sold: !!r.sold, sold_datum: r.sold_datum,
    // undefined als de cloud-kolom te_koop nog niet bestaat: pasCloudToe
    // behoudt dan de lokale waarde in plaats van ze te wissen.
    te_koop: "te_koop" in r ? !!r.te_koop && !r.sold : undefined,
    prijs: r.prijs == null ? null : Number(r.prijs), updated_at: r.updated_at
  };
}
function isTeKoopKolomFout(error) {
  const m = String((error && error.message) || error || "").toLowerCase();
  return m.includes("te_koop") &&
    (m.includes("schema cache") || m.includes("column") || m.includes("does not exist"));
}
// Upsert die niet breekt zolang de te_koop-kolom in Supabase nog ontbreekt:
// opnieuw proberen zonder dat veld, de rest synct gewoon door.
async function upsertRijen(client, rijen) {
  let r = await client.from("lego_sets").upsert(rijen, { onConflict: "id" });
  if (r.error && isTeKoopKolomFout(r.error)) {
    teKoopKolomOntbreekt = true;
    const zonder = (Array.isArray(rijen) ? rijen : [rijen]).map((rij) => {
      const kopie = { ...rij };
      delete kopie.te_koop;
      return kopie;
    });
    r = await client.from("lego_sets")
      .upsert(Array.isArray(rijen) ? zonder : zonder[0], { onConflict: "id" });
  }
  if (r.error) throw r.error;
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
  // Cloud zonder te_koop-kolom: lokale te_koop-waarden per id behouden.
  const lokaalPerId = new Map(sets.map((s) => [s.id, s]));
  for (const s of cloudSets) {
    if (s.te_koop === undefined) {
      const lokaal = lokaalPerId.get(s.id);
      s.te_koop = lokaal ? !!lokaal.te_koop && !s.sold : false;
    }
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
    if (res.data && res.data.length)
      teKoopKolomOntbreekt = !("te_koop" in res.data[0]);
    let cloudSets = (res.data || []).map(vanRij);
    if (localStorage.getItem(EERSTE_SYNC_SLEUTEL) !== "1")
      cloudSets = await eersteMerge(client, cloudSets);
    if (laadWachtrij().length) {
      syncOpnieuw = true;
    } else {
      const veranderd = pasCloudToe(cloudSets);
      const actief = document.activeElement;
      const aanHetTypen = actief && ["INPUT", "TEXTAREA", "SELECT"].includes(actief.tagName);
      if (veranderd && !aanHetTypen && !formulier && !nummerModus) render();
    }
    laatsteSync = Date.now();
    gelukt = true;
    const tijd = new Date().toLocaleTimeString("nl-BE", { hour: "2-digit", minute: "2-digit" });
    if (teKoopKolomOntbreekt) {
      syncStatus(`Ingelogd als ${syncGebruiker.email} — sync aan, laatst gesynct om ${tijd}. ` +
        "Let op: \"te koop\" synct nog niet mee over je toestellen. Draai één keer " +
        "supabase-lego-te-koop.sql in de SQL Editor van het Vocabulaire-project. " +
        "Lokaal werkt alles gewoon.", "fout");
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
