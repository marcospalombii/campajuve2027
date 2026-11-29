/**
 * ==========================================================================
 * GOOGLE APPS SCRIPT — PLANILLA SEPARADA DE ORGANIZADORES (CAMPA JUVE 2027)
 * ==========================================================================
 * Instrucciones para actualizar el Web App:
 * 1. Abrí la planilla de Organizadores > Extensiones > Apps Script.
 * 2. Reemplazá todo el contenido por este código y guardá (Ctrl + S).
 * 3. Seleccioná la función `testDriveAccess` en la barra superior y hacé clic
 *    en "Ejecutar" para autorizar los permisos de Google Drive y verificar la carpeta.
 * 4. Hacé clic en Implementar > Administrar implementaciones > Editar (lápiz) >
 *    Versión: "Nueva versión" > Implementar.
 */

const SHEET_NAME = "Organizadores";
const FALLBACK_SHEET_NAMES = ["Organizadores", "Organizadores 2027", "Inscriptos"];
const DRIVE_FOLDER_ID = "1OPjMC3M0A5JEaoiFJUBaEneeUYksvednVLl81iBkXj4";
const DEFAULT_DRIVE_FOLDER_NAME = "Comprobantes Organizadores Campa Juve 2027";
const MAX_FILE_SIZE_BYTES = 5 * 1024 * 1024; // 5 MB
const TIMEZONE = "America/Argentina/Buenos_Aires";

const DEFAULT_HEADERS = [
  "Código de Inscripción",
  "Fecha de Registro",
  "Equipo de Organización",
  "Apellido y nombre",
  "Fecha de nacimiento",
  "Edad",
  "DNI",
  "Número de teléfono personal",
  "Apellido y nombre de padre/madre/tutor",
  "Número de padre/madre/tutor",
  "Parroquia que pertenece",
  "Localidad",
  "¿Participaste de algún CampaJuve?",
  "Obra social y número de afiliado",
  "¿Es alérgico a algo? ¿A qué?",
  "Alimentación especial",
  "¿Tratamiento médico o medicación diaria?",
  "Modalidad de Pago",
  "Comprobante 1 / Total",
  "Comprobante 2.ª cuota",
  "Última actualización"
];

function jsonResponse_(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

function normalizeText_(val) {
  return String(val || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

function normalizeDigits_(val) {
  return String(val || "").replace(/\D/g, "");
}

function formatNow_() {
  return Utilities.formatDate(new Date(), TIMEZONE, "dd/MM/yyyy HH:mm:ss");
}

function getTargetSheet_(ss) {
  for (let i = 0; i < FALLBACK_SHEET_NAMES.length; i++) {
    const existing = ss.getSheetByName(FALLBACK_SHEET_NAMES[i]);
    if (existing) return existing;
  }
  const sheet = ss.insertSheet(SHEET_NAME);
  sheet.appendRow(DEFAULT_HEADERS);
  sheet.getRange(1, 1, 1, DEFAULT_HEADERS.length)
    .setFontWeight("bold")
    .setBackground("#08223B")
    .setFontColor("#FFFFFF");
  sheet.setFrozenRows(1);
  return sheet;
}

function ensureSheetHeaders_(sheet) {
  if (sheet.getLastRow() === 0) {
    sheet.appendRow(DEFAULT_HEADERS);
    sheet.getRange(1, 1, 1, DEFAULT_HEADERS.length)
      .setFontWeight("bold")
      .setBackground("#08223B")
      .setFontColor("#FFFFFF");
    sheet.setFrozenRows(1);
  }
  return sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
}

function findColumnIndex_(headers, candidates) {
  const normalizedHeaders = headers.map(normalizeText_);
  for (let i = 0; i < candidates.length; i++) {
    const target = normalizeText_(candidates[i]);
    const idx = normalizedHeaders.indexOf(target);
    if (idx !== -1) return idx;
  }
  for (let i = 0; i < candidates.length; i++) {
    const target = normalizeText_(candidates[i]);
    const idx = normalizedHeaders.findIndex((h) => h.includes(target));
    if (idx !== -1) return idx;
  }
  return -1;
}

function getOrCreateDriveFolder_(ss) {
  const folderId = String(DRIVE_FOLDER_ID || "").trim();
  if (folderId) {
    try {
      return DriveApp.getFolderById(folderId);
    } catch (folderErr) {
      try {
        const fileCheck = DriveApp.getFileById(folderId);
        throw new Error(
          `El ID configurado en DRIVE_FOLDER_ID (${folderId}) corresponde al archivo "${fileCheck.getName()}" (${fileCheck.getMimeType()}) y no a una carpeta de Google Drive. Copiá el ID desde la URL de la carpeta (drive.google.com/drive/folders/ID).`
        );
      } catch (fileErr) {
        if (fileErr.message && fileErr.message.includes("DRIVE_FOLDER_ID")) {
          throw fileErr;
        }
        throw new Error(
          `No se pudo acceder a la carpeta de Drive (${folderId}). Verificá que el ID sea correcto y que tu cuenta de Google tenga permiso de editor: ${folderErr.message}`
        );
      }
    }
  }

  let parentFolder = null;
  try {
    const ssFile = DriveApp.getFileById(ss.getId());
    const parents = ssFile.getParents();
    if (parents.hasNext()) {
      parentFolder = parents.next();
      const subFolders = parentFolder.getFoldersByName(DEFAULT_DRIVE_FOLDER_NAME);
      if (subFolders.hasNext()) return subFolders.next();
    }
  } catch (e) {
    // Continuar buscando en Mi Unidad
  }

  const rootFolders = DriveApp.getFoldersByName(DEFAULT_DRIVE_FOLDER_NAME);
  if (rootFolders.hasNext()) return rootFolders.next();

  return parentFolder
    ? parentFolder.createFolder(DEFAULT_DRIVE_FOLDER_NAME)
    : DriveApp.createFolder(DEFAULT_DRIVE_FOLDER_NAME);
}

function inferMimeType_(fileName, providedType) {
  if (providedType && providedType !== "application/octet-stream") {
    return providedType;
  }
  const ext = String(fileName || "").split(".").pop().toLowerCase();
  if (ext === "jpg" || ext === "jpeg") return "image/jpeg";
  if (ext === "png") return "image/png";
  if (ext === "pdf") return "application/pdf";
  return "application/octet-stream";
}

function sanitizeFileName_(name) {
  return String(name || "comprobante")
    .replace(/[\\/:*?"<>|]+/g, "_")
    .replace(/\s+/g, "_")
    .trim();
}

function saveReceiptToDrive_(ss, data, tipoEnvio) {
  const rawBase64 = String(data.comprobanteBase64 || "").trim();
  const fileName = String(data.comprobanteNombre || "").trim();

  if (!rawBase64 || !fileName) {
    throw new Error("No se recibió el archivo del comprobante. Volvé a adjuntarlo e intentá nuevamente.");
  }

  const cleanBase64 = rawBase64.includes(",") ? rawBase64.split(",")[1] : rawBase64;
  const decoded = Utilities.base64Decode(cleanBase64);

  if (!decoded || decoded.length === 0) {
    throw new Error("El archivo del comprobante llegó vacío. Volvé a adjuntarlo.");
  }

  if (decoded.length > MAX_FILE_SIZE_BYTES) {
    throw new Error("El comprobante supera el tamaño máximo permitido de 5 MB.");
  }

  const folder = getOrCreateDriveFolder_(ss);
  const mimeType = inferMimeType_(fileName, data.comprobanteTipo);
  const codePart = sanitizeFileName_(data.codigoInscripcion || "ORG27");
  const dniPart = normalizeDigits_(data.dni) || "SIN_DNI";
  const prefix = tipoEnvio === "segunda_cuota"
    ? `ORG_CUOTA2_${codePart}_${dniPart}`
    : `ORG_${codePart}_${dniPart}`;
  const finalName = `${prefix}_${sanitizeFileName_(fileName)}`;

  const blob = Utilities.newBlob(decoded, mimeType, finalName);
  const savedFile = folder.createFile(blob);

  try {
    savedFile.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
  } catch (shareErr) {
    // Mantener la URL aunque la cuenta restrinja compartir públicamente
  }

  return {
    id: savedFile.getId(),
    name: savedFile.getName(),
    url: savedFile.getUrl()
  };
}

function buildRowByHeaders_(headers, valuesMap) {
  return headers.map((header) => {
    const h = normalizeText_(header);
    if (h === "tipo de envio") return valuesMap.tipoEnvio || "";
    if (h === "rol") return valuesMap.rol || "organizador";
    if (h.includes("equipo") || h.includes("area")) return valuesMap.equipoOrganizador || "";
    if (h.includes("codigo")) return valuesMap.codigoInscripcion || "";
    if (h === "fecha de registro" || h === "fecha") return valuesMap.fechaRegistro || "";
    if (h.includes("ultima actualizacion") || h.includes("actualizacion")) return valuesMap.ultimaActualizacion || "";
    if (h.includes("comprobante 2") || h.includes("segunda cuota") || h.includes("2.a cuota") || h.includes("2a cuota")) {
      return valuesMap.comprobante2 || "";
    }
    if (h.includes("comprobante 1") || (h.includes("comprobante") && h.includes("total")) || h.includes("enlace comprobante")) {
      return valuesMap.comprobante1 || "";
    }
    if (h.includes("nombre de comprobante")) return valuesMap.comprobanteNombre || "";
    if (h.includes("modalidad")) return valuesMap.modalidadPago || "";
    if (h.includes("beca") || h.includes("solidario")) return valuesMap.becaDetalle || "";
    if (h.includes("tutor") && (h.includes("numero") || h.includes("telefono") || h.includes("tel"))) return valuesMap.tutorTelefono || "";
    if (h.includes("tutor") || h.includes("padre") || h.includes("madre")) return valuesMap.tutorNombre || "";
    if (h.includes("apellido") || h.includes("nombre")) return valuesMap.nombreCompleto || "";
    if (h.includes("nacimiento")) return valuesMap.fechaNacimiento || "";
    if (h === "edad") return valuesMap.edad || "";
    if (h === "dni") return valuesMap.dni || "";
    if (h.includes("telefono") || h.includes("celular")) return valuesMap.telefono || "";
    if (h.includes("parroquia")) return valuesMap.parroquia || "";
    if (h.includes("localidad")) return valuesMap.localidad || "";
    if (h.includes("participaste") || h.includes("participo")) return valuesMap.participoCampa || "";
    if (h.includes("obra social")) return valuesMap.obraSocialAfiliado || "";
    if (h.includes("alergi")) return valuesMap.alergias || "";
    if (h.includes("alimentacion")) return valuesMap.alimentacionEspecial || "";
    if (h.includes("tratamiento") || h.includes("medicacion")) return valuesMap.tratamientoMedicacion || "";
    return "";
  });
}

function findOrganizerRow_(sheet, headers, codigo, dni) {
  const lastRow = sheet.getLastRow();
  if (lastRow < 2) return -1;

  const codeCol = findColumnIndex_(headers, ["Código de Inscripción", "Codigo"]);
  const dniCol = findColumnIndex_(headers, ["DNI"]);

  const targetCode = normalizeText_(codigo);
  const validTargetCode = targetCode && targetCode !== "no informado";
  const targetDni = normalizeDigits_(dni);

  const values = sheet.getRange(2, 1, lastRow - 1, headers.length).getValues();

  if (validTargetCode && codeCol !== -1) {
    for (let i = values.length - 1; i >= 0; i--) {
      if (normalizeText_(values[i][codeCol]) === targetCode) {
        return i + 2;
      }
    }
  }

  if (targetDni && dniCol !== -1) {
    for (let i = values.length - 1; i >= 0; i--) {
      if (normalizeDigits_(values[i][dniCol]) === targetDni) {
        return i + 2;
      }
    }
  }

  return -1;
}

/**
 * Función de diagnóstico: ejecutala una vez desde el editor de Apps Script
 * para autorizar permisos de Drive/Sheets y comprobar la carpeta y pestaña.
 */
function testDriveAccess() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = getTargetSheet_(ss);
  const folder = getOrCreateDriveFolder_(ss);
  Logger.log("Planilla OK: %s | Pestaña: %s | Carpeta Drive OK: %s (%s)",
    ss.getName(), sheet.getName(), folder.getName(), folder.getId());
}

function doPost(e) {
  try {
    const rawBody = e && e.postData && e.postData.contents ? e.postData.contents : "";
    if (!rawBody) {
      return jsonResponse_({ ok: false, status: "error", message: "No se recibieron datos en la solicitud." });
    }

    const data = JSON.parse(rawBody);
    const tipoEnvio = data.tipoEnvio || "inscripcion_inicial";
    const rol = data.rol || "organizador";
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const sheet = getTargetSheet_(ss);
    const headers = ensureSheetHeaders_(sheet);
    const nowFormatted = formatNow_();

    let savedReceipt;
    try {
      savedReceipt = saveReceiptToDrive_(ss, data, tipoEnvio);
    } catch (driveErr) {
      return jsonResponse_({
        ok: false,
        status: "error",
        message: "Error al guardar el comprobante en Google Drive: " + driveErr.message
      });
    }

    if (tipoEnvio === "segunda_cuota") {
      const colComprobante2 = findColumnIndex_(headers, [
        "Comprobante 2.ª cuota",
        "Comprobante 2a cuota",
        "Comprobante 2",
        "Segunda cuota"
      ]);
      const colUpdated = findColumnIndex_(headers, [
        "Última actualización",
        "Ultima actualizacion"
      ]);

      const existingRow = findOrganizerRow_(sheet, headers, data.codigoInscripcion, data.dni);

      if (existingRow !== -1 && colComprobante2 !== -1) {
        sheet.getRange(existingRow, colComprobante2 + 1).setValue(savedReceipt.url);
        if (colUpdated !== -1) {
          sheet.getRange(existingRow, colUpdated + 1).setValue(nowFormatted);
        }

        return jsonResponse_({
          ok: true,
          status: "ok",
          rol: rol,
          tipoEnvio: "segunda_cuota",
          updatedRow: existingRow,
          comprobanteUrl: savedReceipt.url
        });
      }

      const rowCuota2 = buildRowByHeaders_(headers, {
        tipoEnvio: tipoEnvio,
        rol: rol,
        equipoOrganizador: data.equipoOrganizador || "",
        codigoInscripcion: data.codigoInscripcion || "",
        fechaRegistro: data.fechaRegistro || nowFormatted,
        nombreCompleto: data.nombreCompleto || "",
        dni: data.dni || "",
        modalidadPago: data.modalidadPago || "2.ª cuota (enero 2027)",
        comprobanteNombre: data.comprobanteNombre || "",
        comprobante1: "",
        comprobante2: savedReceipt.url,
        ultimaActualizacion: nowFormatted
      });

      sheet.appendRow(rowCuota2);

      return jsonResponse_({
        ok: true,
        status: "ok",
        rol: rol,
        tipoEnvio: "segunda_cuota",
        comprobanteUrl: savedReceipt.url
      });
    }

    const rowInitial = buildRowByHeaders_(headers, {
      tipoEnvio: tipoEnvio,
      rol: rol,
      equipoOrganizador: data.equipoOrganizador || "",
      codigoInscripcion: data.codigoInscripcion || "",
      fechaRegistro: data.fechaRegistro || nowFormatted,
      nombreCompleto: data.nombreCompleto || "",
      fechaNacimiento: data.fechaNacimiento || "",
      edad: data.edad || "",
      dni: data.dni || "",
      telefono: data.telefono || "",
      tutorNombre: data.tutorNombre || "",
      tutorTelefono: data.tutorTelefono || "",
      parroquia: data.parroquia || "",
      localidad: data.localidad || "",
      participoCampa: data.participoCampa || "",
      obraSocialAfiliado: data.obraSocialAfiliado || "",
      alergias: data.alergias || "",
      alimentacionEspecial: data.alimentacionEspecial || "",
      tratamientoMedicacion: data.tratamientoMedicacion || "",
      modalidadPago: data.modalidadPago || "",
      becaDetalle: data.becaDetalle || "",
      comprobanteNombre: data.comprobanteNombre || "",
      comprobante1: savedReceipt.url,
      comprobante2: "",
      ultimaActualizacion: nowFormatted
    });

    sheet.appendRow(rowInitial);

    return jsonResponse_({
      ok: true,
      status: "ok",
      rol: rol,
      tipoEnvio: "inscripcion_inicial",
      codigo: data.codigoInscripcion,
      comprobanteUrl: savedReceipt.url
    });
  } catch (error) {
    return jsonResponse_({
      ok: false,
      status: "error",
      message: error && error.message ? error.message : "Error inesperado en el servidor."
    });
  }
}

function doGet() {
  try {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const sheet = getTargetSheet_(ss);
    const organizadores = sheet ? Math.max(0, sheet.getLastRow() - 1) : 0;

    return jsonResponse_({
      ok: true,
      status: "ready",
      service: "Campa Juve 2027 Organizadores API",
      organizadores: organizadores
    });
  } catch (error) {
    return jsonResponse_({
      ok: true,
      status: "ready",
      service: "Campa Juve 2027 Organizadores API",
      organizadores: 0
    });
  }
}
