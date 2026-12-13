// Trenersiden. Alle kall krever headeren x-passord = TRENER_PASSORD.
// GET                      -> elever med status
// GET ?format=csv          -> resultater som CSV (semikolon, åpnes rett i Excel)
// POST { handling: "legg-til", navn, grad }   -> ny elev med engangskode
// POST { handling: "slett", id }
const { db, skjema, PENSUM, nyKode, leverUtlopte, lesBody, sjekkPassord } = require("./_lib");

const GRADER = new Map(PENSUM.map((g) => [g.id, g.grad]));
const tid = (ms) => (ms ? new Date(Number(ms)).toLocaleString("nb-NO", { timeZone: "Europe/Oslo" }) : "");

function status(r) {
  if (r.levert) return "Levert";
  if (r.start) return "Pågår";
  return "Ikke startet";
}

function somRad(r) {
  return {
    id: r.id, navn: r.navn, grad: r.grad, gradNavn: GRADER.get(r.grad) || r.grad, kode: r.kode,
    status: status(r), start: r.start ? Number(r.start) : null, frist: r.frist ? Number(r.frist) : null,
    levert: r.levert ? Number(r.levert) : null, riktige: r.riktige, antall: r.antall,
    besvart: r.svar ? JSON.parse(r.svar).filter((x) => x !== null).length : 0,
  };
}

const csvFelt = (v) => {
  const s = v == null ? "" : String(v);
  // Hindre formler i Excel og escape semikolon/anførselstegn.
  const trygg = /^[=+\-@]/.test(s) ? `'${s}` : s;
  return /[;"\n]/.test(trygg) ? `"${trygg.replace(/"/g, '""')}"` : trygg;
};

module.exports = async (req, res) => {
  if (!process.env.TRENER_PASSORD) return res.status(500).json({ feil: "TRENER_PASSORD er ikke satt i Vercel." });
  if (!sjekkPassord(req)) return res.status(401).json({ feil: "Feil passord." });
  await skjema();

  if (req.method === "GET") {
    const { rows } = await db.execute("SELECT * FROM elever ORDER BY opprettet DESC, id DESC");
    const elever = (await leverUtlopte(rows)).map(somRad);
    if (req.query?.format !== "csv") return res.json({ elever, grader: PENSUM.map((g) => ({ id: g.id, grad: g.grad })) });

    const hode = ["Navn", "Grad", "Kode", "Status", "Startet", "Levert", "Riktige", "Antall spørsmål", "Prosent", "Brukt tid (min)"];
    const linjer = elever.map((e) => [
      e.navn, e.gradNavn, e.kode, e.status, tid(e.start), tid(e.levert), e.riktige ?? "", e.antall ?? "",
      e.antall ? Math.round((100 * e.riktige) / e.antall) : "",
      e.levert && e.start ? Math.round((e.levert - e.start) / 60000) : "",
    ].map(csvFelt).join(";"));
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="teoriprove-${new Date().toISOString().slice(0, 10)}.csv"`);
    return res.send("﻿" + [hode.join(";"), ...linjer].join("\r\n"));
  }

  if (req.method === "POST") {
    const body = lesBody(req);
    if (body.handling === "legg-til") {
      const navn = String(body.navn || "").trim().slice(0, 100);
      if (!navn) return res.status(400).json({ feil: "Skriv inn navnet." });
      if (!GRADER.has(body.grad)) return res.status(400).json({ feil: "Velg en grad." });
      for (let forsok = 0; forsok < 5; forsok++) {
        try {
          const kode = nyKode();
          await db.execute({
            sql: "INSERT INTO elever (navn, grad, kode, opprettet) VALUES (?, ?, ?, ?)",
            args: [navn, body.grad, kode, Date.now()],
          });
          return res.json({ kode });
        } catch (e) {
          if (!String(e.message).includes("UNIQUE")) throw e; // kodekollisjon: prøv en ny
        }
      }
      return res.status(500).json({ feil: "Klarte ikke å lage en unik kode." });
    }
    if (body.handling === "slett") {
      await db.execute({ sql: "DELETE FROM elever WHERE id = ?", args: [Number(body.id)] });
      return res.json({ slettet: true });
    }
    return res.status(400).json({ feil: "Ukjent handling." });
  }

  return res.status(405).json({ feil: "Metoden støttes ikke." });
};
