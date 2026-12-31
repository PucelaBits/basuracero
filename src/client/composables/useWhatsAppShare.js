import { computed } from 'vue';
import axios from 'axios';
import { enviarEventoMatomo } from '../utils/analytics';
import { getRuntimeConfig } from '../utils/runtimeConfig';
import { municipalRecipientTo } from '../utils/municipalRecipient';

export function useWhatsAppShare() {
  const config = getRuntimeConfig();
  const isEnabled = computed(() => config.WHATSAPP_SHARE_ENABLED === 'true');
  const requiresActivation = computed(() => config.WHATSAPP_REQUIRE_ACTIVATION === 'true');
  const phoneNumber = computed(() => config.WHATSAPP_SHARE_PHONE);
  const buttonText = computed(() => config.WHATSAPP_SHARE_BUTTON_TEXT);
  const reportCountText = (count) => (count === 1
    ? config.WHATSAPP_SHARE_REPORT_COUNT_TEXT_SINGULAR
    : config.WHATSAPP_SHARE_REPORT_COUNT_TEXT_PLURAL.replaceAll('{count}', count));
  const dialogTitle = computed(() => config.WHATSAPP_SHARE_DIALOG_TITLE);
  const dialogText = computed(() => requiresActivation.value
    ? config.WHATSAPP_SHARE_DIALOG_TEXT
    : 'Se abrirá WhatsApp con la información de esta incidencia preparada para enviar.');
  const dialogNote = computed(() => requiresActivation.value
    ? config.WHATSAPP_SHARE_DIALOG_NOTE
    : 'Revisa el contenido antes de enviarlo.');

  // Recognize only the bundled defaults; preserve deliberately customized text.
  const defaultTitles = ['Compartir por WhatsApp', 'Informar por WhatsApp'];
  const defaultTexts = [
    'Se abrirá el WhatsApp del organismo responsable.',
    'Cuando pulses aceptar se te redirigirá al WhatsApp del ayuntamiento. Envía el mensaje que aparece para iniciar el bot.'
  ];
  const defaultNotes = [
    'Después, pega la información de la incidencia.',
    'Después, deja pulsado sobre el cuadro de escritura y da Pegar, se autorellenará la ubicación y descripción de esta incidencia.'
  ];
  const normalize = value => String(value || '').trim().replace(/\s+/g, ' ');
  const customOrDefault = (value, defaults, fallback) => {
    const text = normalize(value);
    return !text || defaults.includes(text) ? fallback : String(value).trim();
  };
  const detailDialogTitle = computed(() => {
    const recipient = normalize(config.WHATSAPP_SHARE_RECIPIENT_NAME || 'Ayuntamiento');
    const title = 'Avisar ' + municipalRecipientTo(recipient);
    return customOrDefault(dialogTitle.value, defaultTitles, title);
  });
  const activationSteps = computed(() => {
    if (!requiresActivation.value) return [];
    const steps = [
      customOrDefault(dialogText.value, defaultTexts, 'Envía el mensaje de inicio.'),
      customOrDefault(dialogNote.value, defaultNotes, 'Mantén pulsado el cuadro de texto, pega el aviso y envíalo.')
    ];
    const finalStep = String(config.WHATSAPP_SHARE_DIALOG_FINAL_STEP || '').trim();
    if (finalStep) steps.push(finalStep);
    return steps;
  });

  const enviarWhatsApp = (incidencia) => {
    if (!isEnabled.value) return;

    const mensaje = `${incidencia.descripcion}\n Dirección: ${incidencia.direccion_completa.road || incidencia.direccion_completa.neighbourhood || incidencia.direccion_completa.suburb}${incidencia.direccion_completa.house_number ? ` ${incidencia.direccion_completa.house_number}` : ''}`;
    const mensajeInit = 'Importante: manda este mensaje para iniciar el bot. Después, pega la ubicación y descripción de la incidencia.';
    const mensajeEncoded = encodeURIComponent(requiresActivation.value ? mensajeInit : mensaje);
    const url = `https://wa.me/${phoneNumber.value}?text=${mensajeEncoded}`;

    if (requiresActivation.value) {
      navigator.clipboard.writeText(mensaje).catch(() => {});
    }

    // No bloqueamos la apertura: si la telemetría propia falla, WhatsApp debe
    // conservar exactamente el comportamiento actual para la persona usuaria.
    void axios.post(`/api/incidencias/${incidencia.id}/external-report`, {
      channel: 'whatsapp'
    }).catch(() => {});

    enviarEventoMatomo('Incidencia', 'Informe WhatsApp', `ID: ${incidencia.id}`);
    
    window.open(url, '_blank');
  };

  return {
    isEnabled,
    buttonText,
    reportCountText,
    dialogTitle,
    detailDialogTitle,
    activationSteps,
    dialogText,
    dialogNote,
    requiresActivation,
    enviarWhatsApp
  };
}
