require('dotenv').config();
const express = require('express');
const router = express.Router();
const db = require('../config/database');
const multer = require('multer');
const sharp = require('sharp');
const path = require('path');
const fs = require('fs');
const { obtenerHuellaReportante, obtenerIP } = require('../utils/ip');
const axios = require('axios');
const rateLimit = require('express-rate-limit');
const crypto = require('crypto');
const { toCSV, toGeoJSON } = require('../utils/formatters');
const { getAmigableErrorMessage, getSpecificErrorMessage } = require('../utils/errorMessages');
const { run: runAsync, get: getAsync } = require('../utils/dbAsync');
const { recordActivity } = require('../utils/activity');
const { queueReportNotification } = require('../notifications/routes');
const { resolveWithOwnerCode } = require('../utils/authorResolution');
const { getCachedAppSettings } = require('../admin/settings');

// Asegurarse de que la carpeta uploads existe
const uploadsDir = process.env.UPLOADS_DIR
  ? path.resolve(process.env.UPLOADS_DIR)
  : path.join(__dirname, '..', '..', '..', 'uploads');
if (!fs.existsSync(uploadsDir)) {
  fs.mkdirSync(uploadsDir, { recursive: true });
}

// Configurar Multer para la subida de archivos
const allowedImageMimeTypes = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif']);
const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 5 * 1024 * 1024,
    files: 2,
    fields: 20,
    fieldSize: 64 * 1024,
    parts: 24
  },
  fileFilter: (_req, file, callback) => {
    if (!allowedImageMimeTypes.has(String(file.mimetype || '').toLowerCase())) {
      callback(new multer.MulterError('LIMIT_UNEXPECTED_FILE', file.fieldname));
      return;
    }
    callback(null, true);
  }
}).array('imagenes', 2);

// Limitadores específicos para rutas sensibles
const crearIncidenciaLimiter = rateLimit({
  windowMs: 60 * 60 * 1000, // 1 hora
  max: 20 // máximo 20 incidencias por hora por IP; express-rate-limit usa req.ip
});

const reporteLimiter = rateLimit({
  windowMs: 60 * 60 * 1000, // 1 hora
  max: 50 // máximo 50 reportes por hora por IP; express-rate-limit usa req.ip
});

const publicReadLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 300,
  standardHeaders: true,
  legacyHeaders: false
});

const externalReportBurstLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 5,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Demasiados intentos. Espera un minuto antes de volver a intentarlo.' }
});

const externalReportDailyLimiter = rateLimit({
  windowMs: 24 * 60 * 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Has alcanzado el límite diario de avisos externos.' }
});

const EXTERNAL_REPORT_CHANNELS = new Set(['whatsapp']);

function isSameApplicationOrigin(req) {
  if (process.env.NODE_ENV !== 'production') return true;

  const source = req.get('origin') || req.get('referer');
  if (!source) return false;

  try {
    return new URL(source).origin === new URL(process.env.BASE_URL).origin;
  } catch (_error) {
    return false;
  }
}

function parseTiposQuery(tipoQuery) {
  const rawValues = Array.isArray(tipoQuery)
    ? tipoQuery
    : typeof tipoQuery === 'string'
      ? tipoQuery.split(',')
      : tipoQuery != null
        ? [tipoQuery]
        : [];

  return rawValues
    .flatMap(value => String(value).split(','))
    .map(value => Number.parseInt(value, 10))
    .filter(value => Number.isInteger(value) && value > 0);
}

function parseEtiquetaQuery(etiquetaQuery) {
  if (typeof etiquetaQuery !== 'string') return null;

  const etiqueta = etiquetaQuery.trim().replace(/^#/, '').toLocaleLowerCase('es');
  return /^[\p{L}\p{N}][\p{L}\p{N}_-]{0,49}$/u.test(etiqueta) ? etiqueta : null;
}

function addEtiquetaFilter(whereClause, params, etiqueta) {
  if (!etiqueta) return whereClause;

  // GLOB evita que #recogida incluya, por ejemplo, #recogidas. La etiqueta ya
  // está validada y los patrones se pasan como parámetros SQL.
  whereClause += ` AND (
    LOWER(i.descripcion) GLOB ? OR LOWER(i.descripcion) GLOB ?
    OR LOWER(i.descripcion) GLOB ? OR LOWER(i.descripcion) GLOB ?
  )`;
  params.push(
    `#${etiqueta}`,
    `#${etiqueta}[^a-z0-9_-]*`,
    `*[^a-z0-9_-]#${etiqueta}`,
    `*[^a-z0-9_-]#${etiqueta}[^a-z0-9_-]*`
  );
  return whereClause;
}

// Función para validar el nombre
function validarNombre(nombre) {
  if (!nombre || typeof nombre !== 'string') {
    return getSpecificErrorMessage('validation', 'required');
  }
  const nombreTrimmed = nombre.trim();
  if (nombreTrimmed.length === 0) {
    return getSpecificErrorMessage('validation', 'required');
  }
  if (nombreTrimmed.length > 20) {
    return 'El nombre es demasiado largo. Máximo 20 caracteres.';
  }
  if (!/^[a-zA-Z0-9áéíóúÁÉÍÓÚñÑ\s]+$/.test(nombreTrimmed)) {
    return getSpecificErrorMessage('validation', 'nameInvalid');
  }
  return null; // null significa que no hay error
}

// Función de validación
const validarIncidencia = (incidencia) => {
  const settings = getCachedAppSettings();
  const errores = [];
  if (!incidencia.tipo_id) errores.push('Por favor, selecciona el tipo de incidencia.');
  if (!incidencia.descripcion) errores.push('Por favor, describe lo que has observado.');
  if (!incidencia.latitud) errores.push('Por favor, selecciona la ubicación en el mapa.');
  if (!incidencia.longitud) errores.push('Por favor, selecciona la ubicación en el mapa.');
  if (!incidencia.nombre) errores.push('Por favor, introduce tu nombre.');

  // Validaciones adicionales
  if (incidencia.descripcion && incidencia.descripcion.length > 500)
    errores.push(getSpecificErrorMessage('validation', 'descriptionTooLong'));
  if (incidencia.nombre && incidencia.nombre.length > 100)
    errores.push('El nombre es demasiado largo. Máximo 100 caracteres.');
  if (incidencia.latitud && (incidencia.latitud < -90 || incidencia.latitud > 90))
    errores.push(getSpecificErrorMessage('validation', 'invalidCoordinates'));
  if (incidencia.longitud && (incidencia.longitud < -180 || incidencia.longitud > 180))
    errores.push(getSpecificErrorMessage('validation', 'invalidCoordinates'));

  if (incidencia.latitud < Number(settings.CIUDAD_LAT_MIN) || incidencia.latitud > Number(settings.CIUDAD_LAT_MAX) ||
    incidencia.longitud < Number(settings.CIUDAD_LON_MIN) || incidencia.longitud > Number(settings.CIUDAD_LON_MAX)) {
    errores.push(getSpecificErrorMessage('validation', 'outOfBounds'));
  }

  return errores;
};

function generarCodigoUnico() {
  return crypto.randomBytes(16).toString('hex');
}

// Función para verificar el captcha
async function verificarCaptcha(captchaSolution) {
  const settings = getCachedAppSettings();
  try {
    const captchaResponse = await axios.post('https://api.friendlycaptcha.com/api/v1/siteverify', {
      solution: captchaSolution,
      secret: settings.FRIENDLYCAPTCHA_SECRET
    });

    return captchaResponse.data.success;
  } catch (error) {
    console.error('Error al verificar el captcha:', error);
    return false;
  }
}

function isFriendlyCaptchaEnabled() {
  return getCachedAppSettings().FRIENDLYCAPTCHA_ENABLED === 'true';
}

// Obtener tipos de incidencias
router.get('/tipos', publicReadLimiter, (req, res) => {
  const sql = `
    SELECT *
    FROM tipos_incidencias
    ORDER BY
      CASE
        WHEN LOWER(TRIM(nombre)) IN ('otro', 'otros') THEN 1
        ELSE 0
      END,
      nombre COLLATE NOCASE ASC
  `;

  db.all(sql, [], (err, rows) => {
    if (err) {
      console.error('Error al obtener tipos de incidencias:', err);
      res.status(500).json({ error: getAmigableErrorMessage(err, 'database') });
      return;
    }
    res.json(rows);
  });
});

router.get('/tipos/resumen', publicReadLimiter, (req, res) => {
  const sql = `
    SELECT
      t.id,
      t.nombre,
      t.icono,
      SUM(CASE WHEN i.estado = 'activa' THEN 1 ELSE 0 END) as incidencias_activas,
      SUM(CASE WHEN i.estado = 'solucionada' THEN 1 ELSE 0 END) as incidencias_solucionadas
    FROM tipos_incidencias t
    LEFT JOIN incidencias i
      ON i.tipo_id = t.id
      AND i.estado != 'spam'
    GROUP BY t.id, t.nombre, t.icono
    HAVING incidencias_activas > 0 OR incidencias_solucionadas > 0
    ORDER BY t.nombre COLLATE NOCASE ASC
  `;

  db.all(sql, [], (err, rows) => {
    if (err) {
      console.error('Error al obtener el resumen de tipos de incidencias:', err);
      res.status(500).json({ error: getAmigableErrorMessage(err, 'database') });
      return;
    }

    const resumen = rows.map(row => ({
      id: row.id,
      nombre: row.nombre,
      icono: row.icono || 'mdi-circle',
      incidenciasActivas: row.incidencias_activas || 0,
      incidenciasSolucionadas: row.incidencias_solucionadas || 0
    }));

    const totales = resumen.reduce((acc, tipo) => {
      acc.tipos += 1;
      acc.incidenciasActivas += tipo.incidenciasActivas;
      acc.incidenciasSolucionadas += tipo.incidenciasSolucionadas;
      return acc;
    }, {
      tipos: 0,
      incidenciasActivas: 0,
      incidenciasSolucionadas: 0
    });

    res.json({
      tipos: resumen,
      tiposUnicos: totales.tipos,
      incidenciasActivas: totales.incidenciasActivas,
      incidenciasSolucionadas: totales.incidenciasSolucionadas
    });
  });
});

// Crear una nueva incidencia
router.post('/', crearIncidenciaLimiter, (req, res) => {
  upload(req, res, async function (err) {
    if (err) {
      if (!(err instanceof multer.MulterError)) {
        console.error('Error al subir imagen:', err);
      }
      const status = err instanceof multer.MulterError
        ? err.code === 'LIMIT_FILE_SIZE' ? 413 : 400
        : 500;
      const messageType = err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE'
        ? 'tooLarge'
        : 'upload';
      return res.status(status).json({ error: getSpecificErrorMessage('file', messageType) });
    }

    const errorNombre = validarNombre(req.body.nombre);
    if (errorNombre) {
      return res.status(400).json({ error: errorNombre });
    }

    const { tipo_id, descripcion, latitud, longitud, direccion, 'frc-captcha-solution': captchaSolution } = req.body;

    const errores = validarIncidencia({ ...req.body, nombre: req.body.nombre });
    if (errores.length > 0) {
      return res.status(400).json({ errores });
    }

    if (!req.files || req.files.length === 0) {
      return res.status(400).json({ error: getSpecificErrorMessage('file', 'noImage') });
    }

    try {
      // Validar el captcha
      if (isFriendlyCaptchaEnabled()) {
        const captchaValido = await verificarCaptcha(captchaSolution);
        if (!captchaValido) {
          return res.status(400).json({ error: getSpecificErrorMessage('captcha', 'invalid') });
        }
      }

      const ip = obtenerIP(req);
      const codigoUnico = generarCodigoUnico();

      db.serialize(() => {
        db.run('BEGIN TRANSACTION');

        // Insertar la incidencia en la base de datos
        const sql = `INSERT INTO incidencias (
          tipo_id, 
          descripcion, 
          latitud, 
          longitud, 
          nombre, 
          fecha, 
          direccion, 
          direccion_json,
          ip, 
          codigo_unico, 
          barrio
        ) VALUES (?, ?, ?, ?, ?, datetime('now', 'localtime'), ?, ?, ?, ?, ?)`;

        db.run(sql, [
          tipo_id,
          descripcion,
          latitud,
          longitud,
          req.body.nombre,
          direccion,
          req.body.direccion_json,
          ip,
          codigoUnico,
          req.body.barrio
        ], function (err) {
          if (err) {
            console.error('Error al insertar en la base de datos:', err);
            db.run('ROLLBACK');
            return res.status(500).json({ error: getAmigableErrorMessage(err, 'database') });
          }

          const incidenciaId = this.lastID;
          const writtenFiles = [];

          // Procesar y guardar las imágenes
          const insertImagePromises = req.files.map(async file => {
            const filename = `${crypto.randomUUID()}.jpg`;
            const filepath = path.join(uploadsDir, filename);

            await sharp(file.buffer)
              .rotate()
              .resize(800, 600, { fit: 'inside', withoutEnlargement: true })
              .jpeg({ quality: 80 })
              .toFile(filepath);

            writtenFiles.push(filepath);
            return runAsync(
              'INSERT INTO imagenes_incidencias (incidencia_id, ruta_imagen) VALUES (?, ?)',
              [incidenciaId, filename]
            );
          });

          Promise.all(insertImagePromises)
            .then(() => {
              db.run('COMMIT', async (commitError) => {
                if (commitError) {
                  console.error('Error al confirmar la incidencia:', commitError);
                  res.status(500).json({ error: getSpecificErrorMessage('file', 'processingError') });
                  return;
                }
                await recordActivity({ eventType: 'incidencia_creada', eventGroup: 'incidencias', actorType: 'citizen', incidenciaId });
                const notificationStatus = await queueReportNotification({ incidenceId: incidenciaId, email: req.body.notificationEmail, ownerCode: codigoUnico, requester: ip, consentVersion: req.body.notificationConsentVersion, municipalConsentVersion:req.body.notificationMunicipalConsentVersion });
                res.json({ id: incidenciaId, codigoUnico: codigoUnico, ...(notificationStatus !== 'skipped' ? { notificationStatus } : {}) });
              });
            })
            .catch(async (err) => {
              console.error('Error al insertar imágenes:', err);
              db.run('ROLLBACK', async () => {
                await Promise.all(writtenFiles.map((filePath) => fs.promises.unlink(filePath).catch(() => {})));
                res.status(500).json({ error: getSpecificErrorMessage('file', 'processingError') });
              });
            });
        });
      });
    } catch (error) {
      console.error('Error al procesar la incidencia:', error);
      res.status(500).json({ error: getAmigableErrorMessage(error, 'general') });
    }
  });
});

// Obtener incidencias paginadas
router.get('/', publicReadLimiter, (req, res) => {
  const format = req.query.format?.toLowerCase();
  const page = parseInt(req.query.page) || 1;
  const limit = parseInt(req.query.limit) || 10;
  const offset = (page - 1) * limit;
  const incluirSolucionadas = req.query.incluirSolucionadas === 'true';
  const tipos = parseTiposQuery(req.query.tipo);
  const etiqueta = parseEtiquetaQuery(req.query.etiqueta);

  let whereClause = 'WHERE i.estado != ?';
  let params = ['spam'];
  if (!incluirSolucionadas) {
    whereClause += ' AND i.estado = ?';
    params.push('activa');
  }
  if (tipos.length > 0) {
    whereClause += ` AND i.tipo_id IN (${tipos.map(() => '?').join(', ')})`;
    params.push(...tipos);
  }
  whereClause = addEtiquetaFilter(whereClause, params, etiqueta);

  const countSql = `SELECT COUNT(*) as total FROM incidencias i ${whereClause}`;
  const dataSql = `
    SELECT i.id, i.tipo_id, t.nombre as tipo, t.icono as icono, i.descripcion, i.latitud, i.longitud, i.nombre, i.fecha, i.estado, i.fecha_solucion,
           COALESCE(i.direccion, '') as direccion,
           i.direccion_json,
           (SELECT COUNT(*) FROM reportes_solucion WHERE incidencia_id = i.id) as reportes_solucion,
           (SELECT COUNT(*) FROM reportes_inadecuado WHERE incidencia_id = i.id) as reportes_inadecuado,
           (SELECT COUNT(*) FROM external_report_events WHERE incidencia_id = i.id)
             + COALESCE((SELECT SUM(total) FROM external_report_imports WHERE incidencia_id = i.id), 0) as avisos_externos
    FROM incidencias i
    JOIN tipos_incidencias t ON i.tipo_id = t.id
    ${whereClause}
    ORDER BY i.fecha DESC
    LIMIT ? OFFSET ?
  `;

  db.get(countSql, params, (err, row) => {
    if (err) {
      console.error('Error al obtener el total de incidencias:', err);
      res.status(500).json({ error: 'Error interno del servidor' });
      return;
    }

    const total = row.total;
    const totalPages = Math.ceil(total / limit);

    db.all(dataSql, [...params, limit, offset], (err, rows) => {
      if (err) {
        console.error('Error al obtener incidencias:', err);
        res.status(500).json({ error: 'Error interno del servidor' });
        return;
      }

      // Obtener las imágenes para cada incidencia
      const promises = rows.map(incidencia => {
        return new Promise((resolve, reject) => {
          db.all('SELECT ruta_imagen FROM imagenes_incidencias WHERE incidencia_id = ?', [incidencia.id], (err, imagenes) => {
            if (err) {
              reject(err);
            } else {
              incidencia.imagenes = imagenes.map(img => ({
                ruta_imagen: `/uploads/${img.ruta_imagen}`
              }));
              resolve(incidencia);
            }
          });
        });
      });

      Promise.all(promises)
        .then(incidenciasConImagenes => {
          const incidenciasConDireccion = incidenciasConImagenes.map(incidencia => {
            try {
              incidencia.direccion_completa = incidencia.direccion_json ? JSON.parse(incidencia.direccion_json) : null;
              delete incidencia.direccion_json; // Eliminamos el campo original JSON
            } catch (e) {
              console.error('Error al parsear direccion_json:', e);
              incidencia.direccion_completa = null;
            }
            return incidencia;
          });

          switch (format) {
            case 'csv':
              res.setHeader('Content-Type', 'text/csv');
              res.setHeader('Content-Disposition', 'attachment; filename=incidencias.csv');
              res.send(toCSV(incidenciasConDireccion));
              break;
            case 'geojson':
              res.json(toGeoJSON(incidenciasConDireccion));
              break;
            default:
              res.json({
                incidencias: incidenciasConDireccion,
                currentPage: page,
                totalPages: totalPages,
                totalItems: total
              });
          }
        })
        .catch(error => {
          console.error('Error al obtener las imágenes de las incidencias:', error);
          res.status(500).json({ error: 'Error interno del servidor' });
        });
    });
  });
});

// Obtener todas las incidencias sin paginación
router.get('/todas', publicReadLimiter, (req, res) => {
  const format = req.query.format?.toLowerCase();
  const incluirSolucionadas = req.query.incluirSolucionadas === 'true';
  const tipos = parseTiposQuery(req.query.tipo);
  const etiqueta = parseEtiquetaQuery(req.query.etiqueta);

  let whereClause = 'WHERE i.estado != "spam"';
  let params = [];
  if (!incluirSolucionadas) {
    whereClause += ' AND i.estado = "activa"';
  }
  if (tipos.length > 0) {
    whereClause += ` AND i.tipo_id IN (${tipos.map(() => '?').join(', ')})`;
    params.push(...tipos);
  }
  whereClause = addEtiquetaFilter(whereClause, params, etiqueta);

  const sql = `
    SELECT i.id, i.tipo_id, t.nombre as tipo, t.icono as icono, i.descripcion, i.latitud, i.longitud, i.nombre, i.fecha, i.estado, i.fecha_solucion,
           COALESCE(i.direccion, '') as direccion,
           i.direccion_json,
           (SELECT COUNT(*) FROM reportes_solucion WHERE incidencia_id = i.id) as reportes_solucion,
           (SELECT COUNT(*) FROM reportes_inadecuado WHERE incidencia_id = i.id) as reportes_inadecuado,
           (SELECT COUNT(*) FROM external_report_events WHERE incidencia_id = i.id)
             + COALESCE((SELECT SUM(total) FROM external_report_imports WHERE incidencia_id = i.id), 0) as avisos_externos
    FROM incidencias i
    JOIN tipos_incidencias t ON i.tipo_id = t.id
    ${whereClause}
    ORDER BY i.fecha DESC
  `;

  db.all(sql, params, (err, rows) => {
    if (err) {
      console.error('Error al obtener todas las incidencias:', err);
      res.status(500).json({ error: 'Error interno del servidor' });
      return;
    }

    // Obtener las imágenes para cada incidencia
    const promises = rows.map(incidencia => {
      return new Promise((resolve, reject) => {
        db.all('SELECT ruta_imagen FROM imagenes_incidencias WHERE incidencia_id = ?', [incidencia.id], (err, imagenes) => {
          if (err) {
            reject(err);
          } else {
            incidencia.imagenes = imagenes.map(img => ({
              ruta_imagen: `/uploads/${img.ruta_imagen}`
            }));
            resolve(incidencia);
          }
        });
      });
    });

    Promise.all(promises)
      .then(incidenciasConImagenes => {
        const incidenciasConDireccion = incidenciasConImagenes.map(incidencia => {
          try {
            incidencia.direccion_completa = incidencia.direccion_json ? JSON.parse(incidencia.direccion_json) : null;
            delete incidencia.direccion_json; // Eliminamos el campo original JSON
          } catch (e) {
            console.error('Error al parsear direccion_json:', e);
            incidencia.direccion_completa = null;
          }
          return incidencia;
        });

        switch (format) {
          case 'csv':
            res.setHeader('Content-Type', 'text/csv');
            res.setHeader('Content-Disposition', 'attachment; filename=todas_incidencias.csv');
            res.send(toCSV(incidenciasConDireccion));
            break;
          case 'geojson':
            res.json(toGeoJSON(incidenciasConDireccion));
            break;
          default:
            res.json({
              incidencias: incidenciasConDireccion
            });
        }
      })
      .catch(error => {
        console.error('Error al obtener las imágenes de las incidencias:', error);
        res.status(500).json({ error: 'Error interno del servidor' });
      });
  });
});

router.get('/ultima-actualizacion', publicReadLimiter, (req, res) => {
  db.get('SELECT fecha FROM incidencias ORDER BY datetime(fecha) DESC LIMIT 1', (err, row) => {
    if (err) {
      console.error('Error al obtener la última actualización:', err);
      return res.status(500).json({ error: 'Error al obtener la última actualización' });
    }
    if (row && row.fecha) {
      // Convertir la fecha a timestamp para el cliente
      const timestamp = new Date(row.fecha).getTime();
      res.json({ ultimaActualizacion: timestamp });
    } else {
      res.json({ ultimaActualizacion: null });
    }
  });
});

// Registra una apertura de canal externo. El INSERT idempotente es la fuente de
// verdad: una misma huella solo puede contabilizar una vez cada incidencia.
router.post('/:id/external-report', externalReportBurstLimiter, externalReportDailyLimiter, async (req, res) => {
  if (!req.is('application/json')) {
    return res.status(415).json({ error: 'El contenido debe enviarse como JSON.' });
  }
  if (!isSameApplicationOrigin(req)) {
    return res.status(403).json({ error: 'Origen no permitido.' });
  }

  const incidenciaId = Number.parseInt(req.params.id, 10);
  const channel = String(req.body?.channel || '').trim().toLowerCase();
  if (!Number.isInteger(incidenciaId) || incidenciaId < 1 || !EXTERNAL_REPORT_CHANNELS.has(channel)) {
    return res.status(400).json({ error: 'El aviso externo no es válido.' });
  }

  try {
    const incidencia = await new Promise((resolve, reject) => {
      db.get('SELECT id FROM incidencias WHERE id = ? AND estado = ?', [incidenciaId, 'activa'], (err, row) => {
        if (err) reject(err);
        else resolve(row);
      });
    });
    if (!incidencia) {
      return res.status(404).json({ error: 'Incidencia activa no encontrada.' });
    }

    const result = await runAsync(
      `INSERT OR IGNORE INTO external_report_events
       (incidencia_id, channel, event_type, reporter_fingerprint, created_at)
       VALUES (?, ?, 'redirect_opened', ?, datetime('now', 'localtime'))`,
      [incidenciaId, channel, obtenerHuellaReportante(req)]
    );

    if (result.changes) {
      await recordActivity({ eventType: 'aviso_ayuntamiento_enviado', eventGroup: 'ayuntamiento', actorType: 'citizen', incidenciaId, metadata: { channel } });
    }

    return res.status(result.changes ? 201 : 200).json({
      recorded: Boolean(result.changes),
      eventType: 'redirect_opened'
    });
  } catch (error) {
    console.error('Error al registrar aviso externo:', error);
    return res.status(500).json({ error: 'No se ha podido registrar el aviso externo.' });
  }
});

router.get('/reportes-externos/ranking', publicReadLimiter, async (req, res) => {
  const channel = String(req.query.channel || 'whatsapp').trim().toLowerCase();
  const requestedLimit = Number.parseInt(req.query.limit, 10);
  const limit = Number.isInteger(requestedLimit) ? Math.min(Math.max(requestedLimit, 1), 500) : 20;
  const incluirSolucionadas = String(req.query.incluirSolucionadas || '').toLowerCase() === 'true';
  const incluirDetalles = String(req.query.incluirDetalles || '').toLowerCase() === 'true';
  if (!EXTERNAL_REPORT_CHANNELS.has(channel)) {
    return res.status(400).json({ error: 'Canal no válido.' });
  }

  try {
    const rows = await new Promise((resolve, reject) => {
      db.all(
        `WITH report_totals AS (
           SELECT incidencia_id, channel, COUNT(*) AS total, MIN(created_at) AS primer_aviso_at
           FROM external_report_events
           WHERE channel = ?
           GROUP BY incidencia_id, channel
           UNION ALL
           SELECT incidencia_id, channel, SUM(total) AS total, MIN(first_reported_at) AS primer_aviso_at
           FROM external_report_imports
           WHERE channel = ?
           GROUP BY incidencia_id, channel
         ), aggregated_reports AS (
           SELECT incidencia_id, channel, SUM(total) AS total, MIN(primer_aviso_at) AS primer_aviso_at
           FROM report_totals
           GROUP BY incidencia_id, channel
         )
         SELECT r.incidencia_id AS incidenciaId,
                r.channel,
                SUM(r.total) AS total,
                r.primer_aviso_at AS primerAvisoAt,
                i.estado,
                i.descripcion,
                i.direccion,
                i.barrio,
                i.fecha,
                t.nombre AS tipo,
                t.icono,
                (
                  SELECT ruta_imagen
                  FROM imagenes_incidencias imagen
                  WHERE imagen.incidencia_id = i.id
                  ORDER BY imagen.id ASC
                  LIMIT 1
                ) AS ruta_imagen
         FROM report_totals r
         JOIN incidencias i ON i.id = r.incidencia_id
         LEFT JOIN tipos_incidencias t ON t.id = i.tipo_id
         WHERE i.estado IN (${incluirSolucionadas ? "'activa', 'solucionada'" : "'activa'"})
         GROUP BY r.incidencia_id, r.channel, i.estado
         ORDER BY total DESC, r.incidencia_id DESC
         LIMIT ?`,
        [channel, channel, limit],
        (err, result) => err ? reject(err) : resolve(result)
      );
    });
    return res.json({
      channel,
      incluirSolucionadas,
      ranking: rows.map((row) => ({
        incidenciaId: row.incidenciaId,
        total: Number(row.total),
        channel: row.channel,
        primerAvisoAt: row.primerAvisoAt,
        estado: row.estado,
        url: `/i/${row.incidenciaId}`,
        ...(incluirDetalles ? {
          descripcion: row.descripcion,
          direccion: row.direccion,
          barrio: row.barrio,
          fecha: row.fecha,
          tipo: row.tipo,
          icono: row.icono,
          rutaImagen: row.ruta_imagen ? `/uploads/${row.ruta_imagen}` : null
        } : {})
      }))
    });
  } catch (error) {
    console.error('Error al obtener ranking de avisos externos:', error);
    return res.status(500).json({ error: 'No se ha podido obtener el ranking.' });
  }
});

router.get('/usuarios/ranking', publicReadLimiter, (req, res) => {
  let minIncidencias = parseInt(req.query.minIncidencias) || 1;
  let minVotos = parseInt(req.query.minVotos) || 0;
  let periodo = req.query.periodo || 'total';

  // Validación y sanitización
  if (isNaN(minIncidencias) || minIncidencias < 0) {
    minIncidencias = 1;
  } else if (minIncidencias > 1000) {
    minIncidencias = 1000;
  }

  if (isNaN(minVotos) || minVotos < 0) {
    minVotos = 0;
  } else if (minVotos > 1000) {
    minVotos = 1000;
  }

  let fechaInicio, fechaFin = new Date();
  fechaFin.setHours(23, 59, 59, 999); // Fin del día actual

  switch (periodo) {
    case 'semana':
      fechaInicio = new Date(fechaFin);
      fechaInicio.setDate(fechaFin.getDate() - fechaFin.getDay() + (fechaFin.getDay() === 0 ? -6 : 1));
      fechaInicio.setHours(0, 0, 0, 0);
      break;
    case 'mes':
      fechaInicio = new Date(fechaFin.getFullYear(), fechaFin.getMonth(), 1);
      break;
    case 'total':
      fechaInicio = new Date(0); // Desde el inicio de los tiempos
      break;
    default:
      fechaInicio = new Date(0);
  }

  const sqlRanking = `
    WITH usuarios_con_actividad AS (
      SELECT 
        COALESCE(LOWER(TRIM(i.nombre)), 'usuario anónimo') as nombre_lower,
        MAX(TRIM(i.nombre)) as nombre,
        COUNT(DISTINCT i.id) as incidencias,
        COUNT(DISTINCT CASE WHEN i.estado = 'solucionada' THEN i.id ELSE NULL END) as incidencias_solucionadas,
        0 as votos_solucion
      FROM incidencias i
      WHERE i.estado != 'spam' AND i.fecha >= ? AND i.fecha <= ?
      GROUP BY nombre_lower

      UNION ALL

      SELECT 
        COALESCE(LOWER(TRIM(rs.usuario)), 'usuario anónimo') as nombre_lower,
        MAX(TRIM(rs.usuario)) as nombre,
        0 as incidencias,
        0 as incidencias_solucionadas,
        COUNT(DISTINCT rs.id) as votos_solucion
      FROM reportes_solucion rs
      WHERE rs.fecha >= ? AND rs.fecha <= ?
      GROUP BY nombre_lower
    )
    SELECT 
      nombre_lower,
      MAX(nombre) as nombre,
      SUM(incidencias) as incidencias,
      SUM(incidencias_solucionadas) as incidencias_solucionadas,
      SUM(votos_solucion) as votos_solucion
    FROM usuarios_con_actividad
    GROUP BY nombre_lower
    HAVING SUM(incidencias) >= ? OR SUM(votos_solucion) >= ?
    ORDER BY SUM(incidencias) DESC, SUM(votos_solucion) DESC, nombre_lower
  `;

  db.all(sqlRanking, [
    fechaInicio.toISOString(), fechaFin.toISOString(),
    fechaInicio.toISOString(), fechaFin.toISOString(),
    minIncidencias,
    minVotos
  ], (err, rows) => {
    if (err) {
      console.error('Error al obtener el ranking de usuarios:', err);
      res.status(500).json({ error: 'Error interno del servidor' });
      return;
    }

    const ranking = rows.map((row, index) => ({
      posicion: index + 1,
      nombre: row.nombre || 'Usuario anónimo',
      incidencias: row.incidencias,
      incidenciasSolucionadas: row.incidencias_solucionadas,
      votosSolucion: row.votos_solucion
    }));

    const sqlUsuariosUnicos = `
      SELECT COUNT(DISTINCT COALESCE(LOWER(TRIM(nombre)), 'usuario anónimo')) as usuarios_unicos
      FROM incidencias
      WHERE estado != 'spam' AND fecha >= ? AND fecha <= ?
    `;

    const sqlTotalIncidencias = `
      SELECT COUNT(*) as total_incidencias
      FROM incidencias
      WHERE estado != 'spam' AND fecha >= ? AND fecha <= ?
    `;

    const sqlIncidenciasSolucionadas = `
      SELECT COUNT(*) as incidencias_solucionadas
      FROM incidencias
      WHERE estado = 'solucionada' AND fecha >= ? AND fecha <= ?
    `;

    db.get(sqlUsuariosUnicos, [fechaInicio.toISOString(), fechaFin.toISOString()], (err, rowUsuarios) => {
      if (err) {
        console.error('Error al obtener el número de usuarios únicos:', err);
        res.status(500).json({ error: 'Error interno del servidor' });
        return;
      }

      db.get(sqlTotalIncidencias, [fechaInicio.toISOString(), fechaFin.toISOString()], (err, rowIncidencias) => {
        if (err) {
          console.error('Error al obtener el total de incidencias:', err);
          res.status(500).json({ error: 'Error interno del servidor' });
          return;
        }

        db.get(sqlIncidenciasSolucionadas, [fechaInicio.toISOString(), fechaFin.toISOString()], (err, rowSolucionadas) => {
          if (err) {
            console.error('Error al obtener el total de incidencias solucionadas:', err);
            res.status(500).json({ error: 'Error interno del servidor' });
            return;
          }

          res.json({
            ranking,
            usuariosUnicos: rowUsuarios.usuarios_unicos,
            totalIncidencias: rowIncidencias.total_incidencias,
            incidenciasSolucionadas: rowSolucionadas.incidencias_solucionadas
          });
        });
      });
    });
  });
});

// Obtener incidencia por ID
router.get('/:id', publicReadLimiter, (req, res) => {
  const incidenciaId = req.params.id;

  const sql = `
    SELECT i.id, i.tipo_id, t.nombre as tipo, t.icono as icono, i.descripcion, i.latitud, i.longitud, i.nombre, i.fecha, i.estado, i.fecha_solucion,
           COALESCE(i.direccion, '') as direccion,
           i.direccion_json,
           (SELECT MAX(observed_at) FROM notification_observations WHERE incidencia_id=i.id) AS ultima_comprobacion_pendiente_epoch,
           (SELECT COUNT(*) FROM reportes_solucion WHERE incidencia_id = i.id) as reportes_solucion,
           (SELECT COUNT(*) FROM reportes_inadecuado WHERE incidencia_id = i.id) as reportes_inadecuado,
           (SELECT COUNT(*) FROM external_report_events WHERE incidencia_id = i.id)
             + COALESCE((SELECT SUM(total) FROM external_report_imports WHERE incidencia_id = i.id), 0) as avisos_externos
    FROM incidencias i
    JOIN tipos_incidencias t ON i.tipo_id = t.id
    WHERE i.id = ?
  `;

  db.get(sql, [incidenciaId], (err, row) => {
    if (err) {
      console.error('Error al obtener la incidencia:', err);
      res.status(500).json({ error: 'Error interno del servidor' });
      return;
    }

    if (!row) {
      res.status(404).json({ error: getSpecificErrorMessage('incidencia', 'notFound') });
      return;
    }

    try {
      row.direccion_completa = row.direccion_json ? JSON.parse(row.direccion_json) : null;
      delete row.direccion_json;
    } catch (e) {
      console.error('Error al parsear direccion_json:', e);
      row.direccion_completa = null;
    }

    row.ultima_comprobacion_pendiente = row.ultima_comprobacion_pendiente_epoch ? new Date(row.ultima_comprobacion_pendiente_epoch * 1000).toISOString() : null;
    delete row.ultima_comprobacion_pendiente_epoch;

    // Obtener las imágenes de la incidencia
    db.all('SELECT ruta_imagen FROM imagenes_incidencias WHERE incidencia_id = ?', [incidenciaId], (err, imagenes) => {
      if (err) {
        console.error('Error al obtener las imágenes de la incidencia:', err);
        res.status(500).json({ error: 'Error interno del servidor' });
        return;
      }

      row.imagenes = imagenes.map(img => ({
        ruta_imagen: `/uploads/${img.ruta_imagen}`
      }));

      res.json(row);
    });
  });
});

// Reportar incidencia como solucionada
router.post('/:id/solucionada', reporteLimiter, async (req, res) => {
  const incidenciaId = req.params.id;
  const ip = obtenerIP(req);
  const { 'frc-captcha-solution': captchaSolution, codigoUnico, nombre } = req.body;

  const errorNombre = validarNombre(nombre);
  if (errorNombre) {
    return res.status(400).json({ error: errorNombre });
  }

  try {
    // Validar el captcha
    if (isFriendlyCaptchaEnabled()) {
      const captchaValido = await verificarCaptcha(captchaSolution);
      if (!captchaValido) {
        return res.status(400).json({ error: 'Captcha inválido' });
      }
    }

    // Verificar si la incidencia existe
    const incidencia = await new Promise((resolve, reject) => {
      db.get('SELECT * FROM incidencias WHERE id = ?', [incidenciaId], (err, row) => {
        if (err) reject(err);
        else resolve(row);
      });
    });

    if (!incidencia) {
      return res.status(404).json({ error: 'Incidencia no encontrada' });
    }

    if (incidencia.estado !== 'activa') return res.status(409).json({ error: 'Esta incidencia ya no está pendiente' });
    const esAutor = Boolean(incidencia.codigo_unico && codigoUnico && incidencia.codigo_unico === codigoUnico);

    if (esAutor) {
      const closed = await resolveWithOwnerCode({dbPath:db.dbPath,incidenciaId,codigoUnico,ip,nombre});
      if (!closed) return res.status(409).json({error:'Esta incidencia ya no está pendiente'});
      await recordActivity({ eventType: 'voto_solucion_recibido', eventGroup: 'resolucion', actorType: 'citizen', incidenciaId });
      await recordActivity({ eventType: 'incidencia_resuelta_por_autor', eventGroup: 'resolucion', actorType: 'citizen', incidenciaId });
      return res.json({solucionada:true,reportes_solucion:1,esAutor:true});
    }

    // Verificar si ya existe un reporte de esta IP
    const reporteExistente = await new Promise((resolve, reject) => {
      db.get('SELECT * FROM reportes_solucion WHERE incidencia_id = ? AND ip = ?', [incidenciaId, ip], (err, row) => {
        if (err) reject(err);
        else resolve(row);
      });
    });

    if (reporteExistente) {
      return res.status(400).json({ error: 'Ya has reportado esto antes' });
    }

    // Atomic state/deduplication guard: a late or concurrent report cannot add a vote to a closed incident.
    const inserted = await runAsync(`INSERT INTO reportes_solucion (incidencia_id,ip,fecha,usuario,es_autor)
      SELECT ?,?,datetime('now','localtime'),?,0
      WHERE EXISTS (SELECT 1 FROM incidencias WHERE id=? AND estado='activa')
        AND NOT EXISTS (SELECT 1 FROM reportes_solucion WHERE incidencia_id=? AND ip=?)`,
      [incidenciaId,ip,nombre,incidenciaId,incidenciaId,ip]);
    if (!inserted.changes) {
      const current = await getAsync('SELECT estado FROM incidencias WHERE id=?',[incidenciaId]);
      if (current?.estado !== 'activa') return res.status(409).json({error:'Esta incidencia ya no está pendiente'});
      return res.status(400).json({error:'Ya has reportado esto antes'});
    }

    await recordActivity({ eventType: 'voto_solucion_recibido', eventGroup: 'resolucion', actorType: 'citizen', incidenciaId });

    // Procesar reporte de solución sin código único (reglas de umbral existentes).
    const resultado = await procesarReporteSolucion(incidenciaId);
    return res.json({
      solucionada: resultado.solucionada,
      reportes_solucion: resultado.reportes_solucion,
      mensaje: resultado.solucionada ? 'La incidencia ha sido marcada como solucionada' : 'Reporte de solución registrado, pero la incidencia aún no se ha marcado como solucionada'
    });
  } catch (error) {
    console.error('Error al procesar la solicitud:', error);
    res.status(400).json({ error: error.message });
  }
});

async function procesarReporteSolucion(incidenciaId) {
  const incidencia = await new Promise((resolve, reject) => {
    db.get('SELECT fecha FROM incidencias WHERE id = ?', [incidenciaId], (err, row) => {
      if (err) reject(err);
      else resolve(row);
    });
  });
  const settings = getCachedAppSettings();
  const diasParaConsiderarAntigua = Number.parseInt(settings.DIAS_PARA_CONSIDERAR_ANTIGUA, 10) || 14;
  const diasTranscurridos = (Date.now() - new Date(incidencia.fecha).getTime()) / (1000 * 60 * 60 * 24);
  const reportesNecesarios = diasTranscurridos > diasParaConsiderarAntigua
    ? Number.parseInt(settings.REPORTES_PARA_SOLUCIONAR_ANTIGUA, 10) || 2
    : Number.parseInt(settings.REPORTES_PARA_SOLUCIONAR, 10) || 3;

  // Contar el número de reportes para esta incidencia
  const { count } = await new Promise((resolve, reject) => {
    db.get('SELECT COUNT(*) as count FROM reportes_solucion WHERE incidencia_id = ?', [incidenciaId], (err, row) => {
      if (err) reject(err);
      else resolve(row);
    });
  });

  // Preserve the established threshold; only the first successful transition records its origin.
  if (count >= reportesNecesarios) {
    const closed = await runAsync(`UPDATE incidencias SET estado='solucionada',fecha_solucion=datetime('now','localtime'),cierre_origen='votos' WHERE id=? AND estado='activa'`,[incidenciaId]);
    if (closed.changes) {
      await recordActivity({ eventType: 'incidencia_resuelta_por_votos', eventGroup: 'resolucion', actorType: 'system', incidenciaId, metadata: { votos: count } });
      return { solucionada:true, reportes_solucion:count };
    }
  }
  const current=await getAsync('SELECT estado FROM incidencias WHERE id=?',[incidenciaId]);
  return { solucionada:current?.estado==='solucionada',reportes_solucion:count };
}

// Reportar incidencia como contenido inadecuado o spam
router.post('/:id/inadecuado', reporteLimiter, async (req, res) => {
  const incidenciaId = req.params.id;
  const ip = obtenerIP(req);
  const { 'frc-captcha-solution': captchaSolution } = req.body;

  try {
    // Validar el captcha
    if (isFriendlyCaptchaEnabled()) {
      const captchaValido = await verificarCaptcha(captchaSolution);
      if (!captchaValido) {
        return res.status(400).json({ error: 'Captcha inválido' });
      }
    }

    // Verificar si el usuario ya ha reportado esta incidencia como inadecuada
    const reporteExistente = await new Promise((resolve, reject) => {
      db.get('SELECT * FROM reportes_inadecuado WHERE incidencia_id = ? AND ip = ?', [incidenciaId, ip], (err, row) => {
        if (err) reject(err);
        else resolve(row);
      });
    });

    if (reporteExistente) {
      return res.status(400).json({ error: 'Ya has reportado esto antes como contenido inadecuado' });
    }

    // Insertar el nuevo reporte
    await new Promise((resolve, reject) => {
      db.run('INSERT INTO reportes_inadecuado (incidencia_id, ip, fecha) VALUES (?, ?, datetime("now", "localtime"))', [incidenciaId, ip], (err) => {
        if (err) reject(err);
        else resolve();
      });
    });

    // Contar el número de reportes para esta incidencia
    const { count } = await new Promise((resolve, reject) => {
      db.get('SELECT COUNT(*) as count FROM reportes_inadecuado WHERE incidencia_id = ?', [incidenciaId], (err, row) => {
        if (err) reject(err);
        else resolve(row);
      });
    });

    // Si hay 3 o más reportes, marcar la incidencia como spam
    if (count >= 3) {
      await new Promise((resolve, reject) => {
        db.run('UPDATE incidencias SET estado = ?, fecha_spam = datetime("now", "localtime"), cierre_origen = NULL WHERE id = ?', ['spam', incidenciaId], (err) => {
          if (err) reject(err);
          else resolve();
        });
      });
    }

    res.json({ mensaje: 'Reporte de contenido inadecuado registrado', reportes: count });
  } catch (error) {
    console.error('Error al procesar el reporte de contenido inadecuado:', error);
    res.status(500).json({ error: 'Error interno del servidor' });
  }
});

router.get('/barrios/ranking', publicReadLimiter, (req, res) => {
  let minIncidencias = parseInt(req.query.minIncidencias);
  let periodo = req.query.periodo || 'total';
  const incluirDetalles = req.query.incluirDetalles === 'true';

  // Validación y sanitización
  if (isNaN(minIncidencias) || minIncidencias < 1) {
    minIncidencias = 1;
  } else if (minIncidencias > 1000) {
    minIncidencias = 1000;
  }

  let fechaInicio, fechaFin = new Date();
  fechaFin.setHours(23, 59, 59, 999); // Fin del día actual

  switch (periodo) {
    case 'semana':
      fechaInicio = new Date(fechaFin);
      fechaInicio.setDate(fechaFin.getDate() - fechaFin.getDay() + (fechaFin.getDay() === 0 ? -6 : 1)); // Lunes de esta semana
      fechaInicio.setHours(0, 0, 0, 0);
      break;
    case 'mes':
      fechaInicio = new Date(fechaFin.getFullYear(), fechaFin.getMonth(), 1); // Primer día del mes actual
      break;
    case 'total':
      fechaInicio = new Date(fechaFin.getFullYear(), 0, 1); // Primer día del año actual
      break;
    default:
      fechaInicio = new Date(0); // Desde el inicio de los tiempos
  }

  const sqlRanking = `
    SELECT 
      COALESCE(barrio, 'Sin barrio') as nombre,
      COUNT(*) as incidencias,
      SUM(CASE WHEN estado = 'solucionada' THEN 1 ELSE 0 END) as incidencias_solucionadas
    FROM incidencias
    WHERE estado != 'spam' AND fecha >= ? AND fecha <= ?
    GROUP BY COALESCE(barrio, 'Sin barrio')
    HAVING COUNT(*) >= ?
    ORDER BY incidencias DESC
  `;

  db.all(sqlRanking, [fechaInicio.toISOString(), fechaFin.toISOString(), minIncidencias], (err, rows) => {
    if (err) {
      console.error('Error al obtener el ranking de barrios:', err);
      res.status(500).json({ error: 'Error interno del servidor', details: err.message });
      return;
    }

    const ranking = rows.map((row, index) => ({
      posicion: index + 1,
      nombre: row.nombre,
      incidencias: row.incidencias,
      incidenciasSolucionadas: row.incidencias_solucionadas
    }));

    if (incluirDetalles) {
      const sqlTiposIncidencias = `
        SELECT 
          COALESCE(i.barrio, 'Sin barrio') as nombre,
          i.tipo_id as tipo_id,
          t.nombre as tipo,
          t.icono as icono,
          COUNT(*) as total,
          SUM(CASE WHEN i.estado = 'solucionada' THEN 1 ELSE 0 END) as solucionadas
        FROM incidencias i
        JOIN tipos_incidencias t ON i.tipo_id = t.id
        WHERE i.estado != 'spam' AND i.fecha >= ? AND i.fecha <= ?
        GROUP BY COALESCE(i.barrio, 'Sin barrio'), i.tipo_id, t.nombre, t.icono
      `;

      db.all(sqlTiposIncidencias, [fechaInicio.toISOString(), fechaFin.toISOString()], (err, rowsTipos) => {
        if (err) {
          console.error('Error al obtener los tipos de incidencias por barrio:', err);
          res.status(500).json({ error: 'Error interno del servidor', details: err.message });
          return;
        }

        const tiposIncidenciasPorBarrio = rowsTipos.reduce((acc, row) => {
          if (!acc[row.nombre]) {
            acc[row.nombre] = [];
          }
          acc[row.nombre].push({
            tipo_id: row.tipo_id,
            tipo: row.tipo,
            total: row.total,
            solucionadas: row.solucionadas
          });
          return acc;
        }, {});

        ranking.forEach(barrio => {
          barrio.tiposIncidencias = tiposIncidenciasPorBarrio[barrio.nombre] || [];
        });

        finalizarRespuesta(ranking);
      });
    } else {
      finalizarRespuesta(ranking);
    }
  });

  function finalizarRespuesta(ranking) {
    const sqlBarriosUnicos = `
      SELECT COUNT(DISTINCT COALESCE(barrio, 'Sin barrio')) as barrios_unicos
      FROM incidencias
      WHERE estado != 'spam' AND fecha >= ? AND fecha <= ?
    `;

    const sqlTotalIncidencias = `
      SELECT COUNT(*) as total_incidencias
      FROM incidencias
      WHERE estado != 'spam' AND fecha >= ? AND fecha <= ?
    `;

    const sqlIncidenciasSolucionadas = `
      SELECT COUNT(*) as incidencias_solucionadas
      FROM incidencias
      WHERE estado = 'solucionada' AND fecha >= ? AND fecha <= ?
    `;

    db.get(sqlBarriosUnicos, [fechaInicio.toISOString(), fechaFin.toISOString()], (err, rowBarrios) => {
      if (err) {
        console.error('Error al obtener el número de barrios únicos:', err);
        res.status(500).json({ error: 'Error interno del servidor' });
        return;
      }

      db.get(sqlTotalIncidencias, [fechaInicio.toISOString(), fechaFin.toISOString()], (err, rowIncidencias) => {
        if (err) {
          console.error('Error al obtener el total de incidencias:', err);
          res.status(500).json({ error: 'Error interno del servidor' });
          return;
        }

        db.get(sqlIncidenciasSolucionadas, [fechaInicio.toISOString(), fechaFin.toISOString()], (err, rowSolucionadas) => {
          if (err) {
            console.error('Error al obtener el total de incidencias solucionadas:', err);
            res.status(500).json({ error: 'Error interno del servidor' });
            return;
          }

          res.json({
            ranking,
            barriosUnicos: rowBarrios.barrios_unicos,
            totalIncidencias: rowIncidencias.total_incidencias,
            incidenciasSolucionadas: rowSolucionadas.incidencias_solucionadas
          });
        });
      });
    });
  }
});

module.exports = router;
module.exports.verificarCaptcha = verificarCaptcha;
