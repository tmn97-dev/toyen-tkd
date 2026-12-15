// Påmelding til gradering (åpen side, nås via QR-kode).
// POST { navn, grad } -> eleven legges inn med engangskode til teoriprøven.
// Koden sendes ikke tilbake: treneren deler den ut fra trenersiden når prøven skal tas.
const { db, skjema, PENSUM, nyElev, lesBody } = require("./_lib");

const GRADER = new Map(PENSUM.map((g) => [g.id, g]));
const DOBBEL_MS = 30 * 24 * 60 * 60 * 1000; // samme navn og grad innen 30 dager regnes som samme påmelding

// ponytail: ingen rate limiting; et skjult felt stopper enkle roboter. Trenger vi mer,
// legg på en hemmelig nøkkel i QR-lenken eller Vercel Firewall-regler.
module.exports = async (req, res) => {
  if (req.method !== "POST") return res.status(405).json({ feil: "Bruk POST" });
  const body = lesBody(req);
  if (body.nettside) return res.json({ pameldt: true }); // skjult felt fylt ut: robot

  const navn = String(body.navn || "").replace(/\s+/g, " ").trim();
  if (navn.length < 2) return res.status(400).json({ feil: "Skriv inn fullt navn." });
  if (navn.length > 100) return res.status(400).json({ feil: "Navnet er for langt." });
  const g = GRADER.get(body.grad);
  if (!g) return res.status(400).json({ feil: "Velg beltet ditt." });

  await skjema();
  const svar = { pameldt: true, navn, grad: g.grad, belte: g.belte };

  // Trykket «Meld på» to ganger, eller meldt på igjen før prøven: ikke lag en ny kode.
  const { rows } = await db.execute({
    sql: "SELECT id FROM elever WHERE lower(navn) = lower(?) AND grad = ? AND start IS NULL AND opprettet > ?",
    args: [navn, g.id, Date.now() - DOBBEL_MS],
  });
  if (rows.length) return res.json({ ...svar, alleredePameldt: true });

  await nyElev(navn, g.id);
  return res.json(svar);
};
