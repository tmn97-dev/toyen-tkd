// Felles kode for prøve-API-et: database, pensum og oppbygging av prøver.
// Miljøvariabler (settes i Vercel): TURSO_DATABASE_URL, TURSO_AUTH_TOKEN, TRENER_PASSORD.
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const crypto = require("crypto");
const { createClient } = require("@libsql/client");

const PROVETID_MS = 45 * 60 * 1000;
const SLINGRINGSMONN_MS = 15 * 1000; // nettforsinkelse ved automatisk innlevering
const MAKS_SPORSMAL = 40;            // egen grad først, resten fylles fra tidligere pensum

// pensum.js er skrevet for nettleseren (window.PENSUM); kjør den i en sandkasse.
const sandkasse = { window: {} };
vm.runInNewContext(fs.readFileSync(path.join(process.cwd(), "pensum.js"), "utf8"), sandkasse);
const PENSUM = sandkasse.window.PENSUM;
const ALLE_GWE = PENSUM.filter((g) => g.gwe).map((g) => g.gwe);

const db = createClient({
  url: process.env.TURSO_DATABASE_URL || "file:lokal.db",
  authToken: process.env.TURSO_AUTH_TOKEN,
});

let klar;
function skjema() {
  klar ??= db.execute(`CREATE TABLE IF NOT EXISTS elever (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    navn TEXT NOT NULL,
    grad TEXT NOT NULL,
    kode TEXT NOT NULL UNIQUE,
    opprettet INTEGER NOT NULL,
    start INTEGER, frist INTEGER, levert INTEGER,
    sporsmal TEXT, svar TEXT, flagg TEXT,
    riktige INTEGER, antall INTEGER
  )`);
  return klar;
}

const shuffle = (a) => {
  a = a.slice();
  for (let i = a.length - 1; i > 0; i--) { const j = crypto.randomInt(i + 1); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
};

function sporsmalFor(g) {
  const qs = g.ord.map((w) => ({
    label: "Hva betyr", q: w[0], a: w[1], g,
    feil: g.ord.filter((x) => x[0] !== w[0]).map((x) => x[1]),
  }));
  const gw = g.gwe;
  if (gw) {
    const andre = ALLE_GWE.filter((x) => x !== gw);
    qs.push(
      { label: "Hvilken gwe er dette?", q: "", bilde: { linjer: gw.linjer, tegn: gw.tegn }, a: gw.navn, felt: "navn", andre, g },
      { label: "Hva betyr gwe-en", q: gw.navn, a: gw.betyr, felt: "betyr", andre, g },
      { label: "Hva representerer", q: gw.navn, a: gw.representerer, felt: "representerer", andre, g },
    );
  }
  return qs;
}

// Lager en prøve for en grad. Hvert spørsmål lagres med alternativer og fasit (indeks).
function lagProve(gradId) {
  const idx = PENSUM.findIndex((g) => g.id === gradId);
  if (idx < 0) throw new Error(`Ukjent grad: ${gradId}`);
  const egne = sporsmalFor(PENSUM[idx]);
  const tidligere = PENSUM.slice(0, idx).flatMap(sporsmalFor);
  const valgt = shuffle([
    ...shuffle(egne).slice(0, MAKS_SPORSMAL),
    ...shuffle(tidligere).slice(0, Math.max(0, MAKS_SPORSMAL - egne.length)),
  ]);
  const kjente = new Set(PENSUM.slice(0, idx + 1).map((g) => g.gwe).filter(Boolean));
  return valgt.map((s) => {
    const feil = s.felt
      ? [...shuffle(s.andre.filter((x) => kjente.has(x))), ...shuffle(s.andre.filter((x) => !kjente.has(x)))]
          .slice(0, 3).map((x) => x[s.felt])
      : shuffle([...new Set(s.feil)].filter((x) => x !== s.a)).slice(0, 3);
    const valg = shuffle([s.a, ...feil]);
    return { label: s.label, q: s.q, bilde: s.bilde || null, grad: s.g.grad, valg, fasit: valg.indexOf(s.a) };
  });
}

// Ingen bokstaver/tall som kan forveksles (0/O, 1/I/L).
const TEGN = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const nyKode = () => Array.from({ length: 6 }, () => TEGN[crypto.randomInt(TEGN.length)]).join("");

// Legger inn en elev med en ny, unik engangskode og returnerer koden.
async function nyElev(navn, grad) {
  for (let forsok = 0; forsok < 5; forsok++) {
    const kode = nyKode();
    try {
      await db.execute({
        sql: "INSERT INTO elever (navn, grad, kode, opprettet) VALUES (?, ?, ?, ?)",
        args: [navn, grad, kode, Date.now()],
      });
      return kode;
    } catch (e) {
      if (!String(e.message).includes("UNIQUE")) throw e; // kodekollisjon: prøv en ny
    }
  }
  throw new Error("Klarte ikke å lage en unik kode.");
}

// Fullfører en prøve: regner ut poeng fra lagrede svar.
async function fullfor(rad, naa) {
  const sp = JSON.parse(rad.sporsmal);
  const svar = JSON.parse(rad.svar || "[]");
  const riktige = sp.filter((s, i) => svar[i] === s.fasit).length;
  const levert = Math.min(naa, Number(rad.frist));
  await db.execute({
    sql: "UPDATE elever SET levert = ?, riktige = ?, antall = ? WHERE id = ? AND levert IS NULL",
    args: [levert, riktige, sp.length, rad.id],
  });
  return { ...rad, levert, riktige, antall: sp.length };
}

// Prøver der fristen er passert uten innlevering, leveres automatisk med det som er lagret.
async function leverUtlopte(rader) {
  const naa = Date.now();
  return Promise.all(rader.map((r) =>
    r.start && !r.levert && naa > Number(r.frist) + SLINGRINGSMONN_MS ? fullfor(r, naa) : r));
}

function lesBody(req) {
  if (req.body && typeof req.body === "object") return req.body;
  try { return JSON.parse(req.body || "{}"); } catch { return {}; }
}

function sjekkPassord(req) {
  const forventet = process.env.TRENER_PASSORD;
  const gitt = String(req.headers["x-passord"] || "");
  if (!forventet) return false;
  const a = Buffer.from(gitt), b = Buffer.from(forventet);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

module.exports = {
  db, skjema, PENSUM, PROVETID_MS, SLINGRINGSMONN_MS, lagProve, nyKode, nyElev, fullfor, leverUtlopte, lesBody, sjekkPassord,
};
