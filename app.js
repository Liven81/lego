// Lego — Lievens collectie. Data lokaal in localStorage, gesynct via
// Supabase (project "Vocabulaire", tabel lego_sets) zodra ingelogd.
// Zelfde patronen als de Recepten-app: offline wachtrij, eerste merge
// als union, daarna cloud als bron van waarheid.
const APP_VERSIE = "1.0";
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

/* ---------- Weergave ---------- */
function statistieken() {
  const bezit = sets.filter((s) => !s.sold);
  return {
    bezit: bezit.length,
    stukken: bezit.reduce((som, s) => som + (Number(s.stukken) || 0), 0),
    sold: sets.length - bezit.length
  };
}
function zichtbareSets() {
  const q = zoekterm.trim().toLowerCase();
  let lijst = sets.filter((s) => {
    if (filter === "bezit" && s.sold) return false;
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
  else if (sortering === "aankoop") lijst.sort((a, b) =>
    String(b.aankoopdatum || "").localeCompare(String(a.aankoopdatum || "")) || opNaam(a, b));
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
  return `<article class="kaart${s.sold ? " verkocht" : ""}" data-id="${esc(s.id)}">
    <div class="foto-wrap">${fotoHtml(s)}${s.sold ? '<span class="sold-badge">SOLD</span>' : ""}</div>
    <div class="kaart-body">
      ${s.nummer ? `<div class="kaart-nummer">${esc(s.nummer)}</div>` : ""}
      <div class="kaart-titel">${esc(titelVan(s))}</div>
      <div class="kaart-meta">${meta.join("")}</div>
      ${s.sold && s.sold_datum ? `<div class="sold-datum">Verkocht op ${datumNl(s.sold_datum)}</div>` : ""}
      ${!s.sold && s.aankoopdatum ? `<div class="kaart-meta"><span>Gekocht op ${datumNl(s.aankoopdatum)}</span></div>` : ""}
      <div class="kaart-knoppen">
        <button type="button" class="sold-btn${s.sold ? " is-sold" : ""}" data-actie="sold" data-id="${esc(s.id)}"
          aria-pressed="${s.sold ? "true" : "false"}">${s.sold ? "SOLD ✓" : "SOLD"}</button>
        <button type="button" class="bewerk-btn" data-actie="bewerk" data-id="${esc(s.id)}">Bewerk</button>
      </div>
    </div>
  </article>`;
}
function formulierHtml() {
  const bestaand = formulier && formulier.id
    ? sets.find((s) => s.id === formulier.id) : null;
  const s = bestaand || {
    nummer: "", naam: "", leeftijd: "", stukken: "", thema: "",
    aankoopdatum: vandaagIso(), prijs: "", foto_url: ""
  };
  return `<section class="formulier-paneel" id="formulier-paneel">
    <h2>${bestaand ? "Set bewerken" : "Set toevoegen"}</h2>
    <div class="veld">
      <label for="f-nummer">Legonummer <span class="hint">(bv. 75192)</span></label>
      <div class="nummer-rij">
        <input id="f-nummer" type="text" inputmode="numeric" autocomplete="off"
          value="${esc(s.nummer || "")}" placeholder="Setnummer">
        <a class="zoek-op-btn" id="f-zoek-op" href="https://rebrickable.com/search/?q=${encodeURIComponent(s.nummer || "")}"
          target="_blank" rel="noopener">Zoek op</a>
      </div>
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
    <div class="veld-rij">
      <div class="veld">
        <label for="f-aankoopdatum">Aankoopdatum</label>
        <input id="f-aankoopdatum" type="date" value="${esc(s.aankoopdatum || "")}">
      </div>
      <div class="veld">
        <label for="f-foto-url">Foto-URL <span class="hint">(optioneel)</span></label>
        <input id="f-foto-url" type="url" autocomplete="off" value="${esc(s.foto_url || "")}" placeholder="https://…">
      </div>
    </div>
    <p class="foutmelding" id="f-fout" hidden></p>
    <div class="formulier-knoppen">
      <button type="button" class="bewaar-btn" id="f-bewaar">${bestaand ? "Bewaar wijzigingen" : "Set toevoegen"}</button>
      <button type="button" class="annuleer-btn" id="f-annuleer">Annuleer</button>
      ${bestaand ? `<button type="button" class="verwijder-btn${verwijderZeker ? " zeker" : ""}" id="f-verwijder">${verwijderZeker ? "Zeker verwijderen?" : "Verwijder set"}</button>` : ""}
    </div>
  </section>`;
}
function render() {
  const stats = statistieken();
  const lijst = zichtbareSets();
  const chips = [
    ["alles", "Alles", sets.length],
    ["bezit", "In bezit", stats.bezit],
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
        <option value="aankoop"${sortering === "aankoop" ? " selected" : ""}>Aankoopdatum (nieuwste eerst)</option>
      </select>
    </div>
    <p class="resultaat-aantal">${lijst.length} ${lijst.length === 1 ? "set" : "sets"} getoond</p>
    ${lijst.length
      ? `<div class="kaarten">${lijst.map(kaartHtml).join("")}</div>`
      : `<p class="leeg">Geen sets gevonden.<br>Pas je zoekopdracht of filter aan, of voeg een set toe met de knop "+ Set".</p>`}
  `;
  koppelEvents();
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
    render();
    const paneel = document.getElementById("formulier-paneel");
    paneel.scrollIntoView({ behavior: "smooth", block: "start" });
    document.getElementById("f-nummer").focus();
  });
  app.querySelectorAll("[data-filter]").forEach((b) =>
    b.addEventListener("click", () => { filter = b.dataset.filter; render(); }));
  document.getElementById("sortering").addEventListener("change", (e) => {
    sortering = e.target.value; render();
  });
  app.querySelectorAll("[data-actie]").forEach((b) =>
    b.addEventListener("click", () => {
      if (b.dataset.actie === "sold") wisselSold(b.dataset.id);
      else if (b.dataset.actie === "bewerk") {
        formulier = { id: b.dataset.id };
        verwijderZeker = false;
        render();
        document.getElementById("formulier-paneel")
          .scrollIntoView({ behavior: "smooth", block: "start" });
      }
    }));
  if (formulier) koppelFormulier();
}
function formulierFout(tekst) {
  const el = document.getElementById("f-fout");
  el.textContent = tekst;
  el.hidden = false;
  el.scrollIntoView({ behavior: "smooth", block: "center" });
}
function koppelFormulier() {
  const nummerVeld = document.getElementById("f-nummer");
  nummerVeld.addEventListener("input", () => {
    document.getElementById("f-zoek-op").href =
      "https://rebrickable.com/search/?q=" + encodeURIComponent(nummerVeld.value.trim());
  });
  document.getElementById("f-annuleer").addEventListener("click", () => {
    formulier = null; verwijderZeker = false; render();
  });
  document.getElementById("f-bewaar").addEventListener("click", bewaarFormulier);
  const verwijderBtn = document.getElementById("f-verwijder");
  if (verwijderBtn) verwijderBtn.addEventListener("click", () => {
    if (!verwijderZeker) { verwijderZeker = true; render();
      document.getElementById("formulier-paneel").scrollIntoView({ block: "start" }); return; }
    verwijderSet(formulier.id);
  });
}
function bewaarFormulier() {
  const nummer = document.getElementById("f-nummer").value.trim();
  const naam = document.getElementById("f-naam").value.trim();
  const stukkenTekst = document.getElementById("f-stukken").value.trim();
  const leeftijd = document.getElementById("f-leeftijd").value.trim();
  const thema = document.getElementById("f-thema").value.trim();
  const prijsTekst = document.getElementById("f-prijs").value.trim().replace(",", ".");
  const aankoopdatum = document.getElementById("f-aankoopdatum").value;
  const fotoUrl = document.getElementById("f-foto-url").value.trim();

  if (!nummer && !naam) return formulierFout("Vul minstens een legonummer of een naam in.");
  if (nummer && !/^[\dA-Za-z-]+$/.test(nummer))
    return formulierFout("Het legonummer mag alleen cijfers, letters en streepjes bevatten.");
  let stukken = null;
  if (stukkenTekst) {
    stukken = Number(stukkenTekst);
    if (!Number.isInteger(stukken) || stukken < 0)
      return formulierFout("Aantal stukken moet een heel getal van 0 of meer zijn.");
  }
  let prijs = null;
  if (prijsTekst) {
    prijs = Number(prijsTekst);
    if (isNaN(prijs) || prijs < 0)
      return formulierFout("Prijs moet een getal zijn, bv. 49,99.");
    prijs = Math.round(prijs * 100) / 100;
  }
  if (fotoUrl && !/^https?:\/\//i.test(fotoUrl))
    return formulierFout("De foto-URL moet met http:// of https:// beginnen.");

  const bestaand = formulier.id ? sets.find((s) => s.id === formulier.id) : null;
  const set = bestaand || {
    id: nieuweId(), foto: null, sold: false, sold_datum: null
  };
  Object.assign(set, {
    nummer: nummer || null, naam, leeftijd: leeftijd || null, stukken,
    thema: thema || null, prijs, aankoopdatum: aankoopdatum || null,
    foto_url: fotoUrl || null, updated_at: new Date().toISOString()
  });
  if (!bestaand) sets.push(set);
  bewaarSets();
  syncMutatie({ actie: "upsert", set: { ...set } });
  formulier = null; verwijderZeker = false;
  render();
  toast(bestaand ? `“${titelVan(set)}” bewaard.` : `“${titelVan(set)}” toegevoegd aan je collectie.`);
}
function wisselSold(id) {
  const set = sets.find((s) => s.id === id);
  if (!set) return;
  set.sold = !set.sold;
  set.sold_datum = set.sold ? vandaagIso() : null;
  set.updated_at = new Date().toISOString();
  bewaarSets();
  syncMutatie({ actie: "upsert", set: { ...set } });
  render();
  toast(set.sold
    ? `“${titelVan(set)}” gemarkeerd als SOLD.`
    : `“${titelVan(set)}” staat weer in je bezit.`);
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
  formulier = null; verwijderZeker = false;
  render();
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
    aankoopdatum: s.aankoopdatum || null,
    prijs: s.prijs == null ? null : Number(s.prijs),
    updated_at: s.updated_at || new Date().toISOString(),
    aangemaakt_door: syncGebruiker ? syncGebruiker.id : null
  };
}
function vanRij(r) {
  return {
    id: r.id, nummer: r.nummer, naam: r.naam || "", leeftijd: r.leeftijd,
    stukken: r.stukken, thema: r.thema, foto: r.foto, foto_url: r.foto_url,
    sold: !!r.sold, sold_datum: r.sold_datum, aankoopdatum: r.aankoopdatum,
    prijs: r.prijs == null ? null : Number(r.prijs), updated_at: r.updated_at
  };
}
async function voerOpUit(client, op) {
  let r;
  if (op.actie === "upsert") {
    r = await client.from("lego_sets").upsert(naarRij(op.set), { onConflict: "id" });
  } else if (op.actie === "verwijder") {
    r = await client.from("lego_sets").delete().eq("id", op.id);
  }
  if (r && r.error) throw r.error;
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
    const r = await client.from("lego_sets").upsert(uploaden, { onConflict: "id" });
    if (r.error) throw r.error;
    for (const rij of uploaden) cloudPerId.set(rij.id, vanRij(rij));
  }
  localStorage.setItem(EERSTE_SYNC_SLEUTEL, "1");
  return [...cloudPerId.values()];
}
function pasCloudToe(cloudSets) {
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
    let cloudSets = (res.data || []).map(vanRij);
    if (localStorage.getItem(EERSTE_SYNC_SLEUTEL) !== "1")
      cloudSets = await eersteMerge(client, cloudSets);
    if (laadWachtrij().length) {
      syncOpnieuw = true;
    } else {
      const veranderd = pasCloudToe(cloudSets);
      const actief = document.activeElement;
      const aanHetTypen = actief && ["INPUT", "TEXTAREA", "SELECT"].includes(actief.tagName);
      if (veranderd && !aanHetTypen && !formulier) render();
    }
    laatsteSync = Date.now();
    gelukt = true;
    const tijd = new Date().toLocaleTimeString("nl-BE", { hour: "2-digit", minute: "2-digit" });
    syncStatus(`Ingelogd als ${syncGebruiker.email} — sync aan. Laatst gesynct om ${tijd}.`);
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
    sets = lokaal;
  } else {
    try {
      const antwoord = await fetch("sets.json", { cache: "no-cache" });
      if (!antwoord.ok) throw new Error(antwoord.status);
      sets = await antwoord.json();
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
