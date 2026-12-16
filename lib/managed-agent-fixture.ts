// An original, synthetic PDF. No user files or production data enter this POC.
export function managedAgentFixture() {
  const lines = [
    "OBRA FICTICIA - MEDICIONES Y TARIFAS DE PRUEBA",
    "M01 | Pintura de paredes interiores | 20 m2 | 12.50 EUR/m2",
    "M02 | Proteccion de suelo durante los trabajos | 8 m2 | 3.25 EUR/m2",
    "M03 | Limpieza final | 1 ud | sin tarifa confirmada",
    "Tarifas ficticias sin IVA. No se ha indicado el tipo de IVA.",
  ];
  const contents = `BT /F1 12 Tf 45 790 Td 21 TL ${lines.map((line) => `(${line}) Tj`).join(" T* ")} ET\n`;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    `<< /Length ${Buffer.byteLength(contents)} >>\nstream\n${contents}endstream`,
  ];
  let pdf = "%PDF-1.4\n";
  const offsets = ["0000000000 65535 f \n"];
  for (const [index, object] of objects.entries()) {
    offsets.push(`${String(Buffer.byteLength(pdf)).padStart(10, "0")} 00000 n \n`);
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
  }
  return Buffer.from(`${pdf}xref\n0 6\n${offsets.join("")}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${Buffer.byteLength(pdf)}\n%%EOF\n`);
}
