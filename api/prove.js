// Elevens prøve: start med kode, lagre svar underveis, lever.
// POST { handling: "start" | "lagre" | "lever", kode, svar?, flagg? }
const { db, skjema, PROVETID_MS, SLINGRINGSMONN_MS, lagProve, fullfor, leverUtlopte, lesBody } = require("./_lib");

const utenFasit = (sp) => sp.map(({ fasit, ...rest }) => rest);

function rensSvar(svar, n) {
  return Array.from({ length: n }, (_, i) => (Number.isInteger(svar?.[i]) && svar[i] >= 0 && svar[i] < 4 ? svar[i] : null));
}
const rensFlagg = (flagg, n) => Array.from({ length: n }, (_, i) => !!flagg?.[i]);

module.exports = async (req, res) => {
  if (req.method !== "POST") return res.status(405).json({ feil: "Bruk POST" });
  await skjema();
  const { handling, kode, svar, flagg } = lesBody(req);
  const k = String(kode || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (!k) return res.status(400).json({ feil: "Skriv inn koden din." });

  const { rows } = await db.execute({ sql: "SELECT * FROM elever WHERE kode = ?", args: [k] });
  if (!rows.length) return res.status(404).json({ feil: "Fant ikke koden. Sjekk at den er riktig skrevet." });
  let [rad] = await leverUtlopte(rows);
  const naa = Date.now();

  if (rad.levert) return res.status(409).json({ feil: "Denne koden er allerede brukt, og prøven er levert.", levert: true });

  if (handling === "start") {
    if (!rad.start) {
      const sp = lagProve(rad.grad);
      const frist = naa + PROVETID_MS;
      await db.execute({
        sql: "UPDATE elever SET start = ?, frist = ?, sporsmal = ?, svar = '[]', flagg = '[]' WHERE id = ? AND start IS NULL",
        args: [naa, frist, JSON.stringify(sp), rad.id],
      });
      ({ rows: [rad] } = await db.execute({ sql: "SELECT * FROM elever WHERE id = ?", args: [rad.id] }));
    }
    // Startet prøve kan fortsettes (f.eks. ny telefon), men klokka går videre.
    const sp = JSON.parse(rad.sporsmal);
    return res.json({
      navn: rad.navn, grad: rad.grad, frist: Number(rad.frist), naa,
      sporsmal: utenFasit(sp), svar: rensSvar(JSON.parse(rad.svar || "[]"), sp.length),
      flagg: rensFlagg(JSON.parse(rad.flagg || "[]"), sp.length),
    });
  }

  if (!rad.start) return res.status(400).json({ feil: "Prøven er ikke startet." });
  const n = JSON.parse(rad.sporsmal).length;
  const iTide = naa <= Number(rad.frist) + SLINGRINGSMONN_MS;

  if (handling === "lagre" || handling === "lever") {
    if (iTide) {
      await db.execute({
        sql: "UPDATE elever SET svar = ?, flagg = ? WHERE id = ? AND levert IS NULL",
        args: [JSON.stringify(rensSvar(svar, n)), JSON.stringify(rensFlagg(flagg, n)), rad.id],
      });
    }
    if (handling === "lever" || !iTide) {
      ({ rows: [rad] } = await db.execute({ sql: "SELECT * FROM elever WHERE id = ?", args: [rad.id] }));
      await fullfor(rad, naa);
      return res.json({ levert: true, forSent: !iTide });
    }
    return res.json({ lagret: true, frist: Number(rad.frist), naa });
  }

  return res.status(400).json({ feil: "Ukjent handling." });
};
