<template>
  <v-app>
    <v-main class="d-flex align-center justify-center bg-grey-lighten-4">
      <v-card max-width="440" width="100%" class="municipal-confirm-card ma-4 pa-3" elevation="2">
        <p class="text-overline text-primary px-4">{{ appName }}</p>
        <v-card-title class="text-wrap" tag="h1">{{ titulo }}</v-card-title>
        <v-card-text>
          <p v-if="resultado" ref="resultadoTexto" tabindex="-1" role="status" class="resultado-texto">{{ resultado }}</p>
          <p v-else-if="cargando" role="status">Cargando aviso…</p>
          <template v-else-if="preview">
            <NotificationIncidentPreview :photo="preview.photo" :street="preview.street" :type="preview.type" />
            <p>Confirma solo si ya le has enviado el aviso.</p>
          </template>
          <p v-if="!resultado && errorTemporal" role="alert" class="mt-3 text-error">{{ errorTemporal }}</p>
        </v-card-text>
        <v-card-actions class="px-4 pb-3 flex-column align-stretch">
          <template v-if="!resultado && preview">
            <template v-for="(choice, index) in choices" :key="choice">
              <v-btn v-if="choice === 'done'" block size="large" :variant="index === 0 ? 'flat' : 'outlined'" color="primary"
                :class="index === 1 ? 'ma-0 mt-2' : ''" :loading="enviando" :disabled="enviando" @click="confirmar">Ya he avisado</v-btn>
              <v-btn v-else block size="large" :variant="index === 0 ? 'flat' : 'outlined'" color="primary"
                :class="index === 1 ? 'ma-0 mt-2' : ''" :disabled="enviando" :href="enlaceAvisar" rel="noreferrer">{{ whatsAppEnabled ? 'Avisar ahora' : 'Ver aviso' }}</v-btn>
            </template>
          </template>
          <v-btn v-else-if="!resultado && !cargando" block size="large" variant="flat" color="primary" @click="cargarPreview">Reintentar</v-btn>
          <v-btn v-else-if="resultado && incidenciaId" block size="large" variant="flat" :href="'/i/' + incidenciaId" color="primary">Ver aviso</v-btn>
          <v-btn v-else-if="resultado" block size="large" variant="flat" href="/" color="primary">Volver a {{ appName }}</v-btn>
        </v-card-actions>
      </v-card>
    </v-main>
  </v-app>
</template>

<script setup>
import { computed, nextTick, onMounted, ref } from 'vue'
import { getRuntimeConfig } from '../utils/runtimeConfig'
import { notificationPost, safePreviewPhoto, validEmailActionToken, validPreview, validPreviewText } from '../utils/notificationPreview'
import NotificationIncidentPreview from './NotificationIncidentPreview.vue'
import { municipalRecipientTo } from '../utils/municipalRecipient'

const props = defineProps({ token: String, choice: String })
const config = getRuntimeConfig()
const appName = config.APP_NAME
const whatsAppEnabled = config.WHATSAPP_SHARE_ENABLED === true || config.WHATSAPP_SHARE_ENABLED === 'true'
const valido = ['done','now'].includes(props.choice) && validEmailActionToken(props.token)
const choices = ['done','now']
const cargando = ref(false), enviando = ref(false), preview = ref(null)
const resultado = ref(valido ? '' : 'Este enlace no es válido. Abre de nuevo el enlace del correo.')
const errorTemporal = ref(''), incidenciaId = ref(null), resultadoTexto = ref(null)
const destinatario = computed(() => (preview.value?.recipientName || config.WHATSAPP_SHARE_RECIPIENT_NAME || 'Ayuntamiento').trim())
const destinatarioConArticulo = computed(() => municipalRecipientTo(destinatario.value))
const titulo = computed(() => resultado.value ? (incidenciaId.value ? 'Confirmación registrada' : 'Enlace no disponible')
  : props.choice === 'now' ? 'Abriendo aviso…' : `¿Has avisado ${destinatarioConArticulo.value}?`)
const enlaceAvisar = computed(() => preview.value ? `/i/${preview.value.incidenciaId}${whatsAppEnabled ? '?avisarAyuntamiento=1' : ''}` : undefined)

async function mostrarResultado(texto, id = null) {
  incidenciaId.value = id; resultado.value = texto
  await nextTick(); resultadoTexto.value?.focus()
}
async function cargarPreview() {
  if (!valido || cargando.value || resultado.value) return
  cargando.value = true; errorTemporal.value = ''
  try {
    const {status,data}=await notificationPost('/api/notificaciones/ayuntamiento/preview',{token:props.token})
    if ([400,410].includes(status)) return await mostrarResultado('Este enlace no es válido o ha caducado.')
    if (status !== 200 || !validPreview(data) || typeof data.acknowledged !== 'boolean' || !validPreviewText(data.recipientName)) throw Error('preview')
    if (data.acknowledged) return await mostrarResultado('Gracias. Hemos registrado que ya has avisado.',data.incidenciaId)
    if (props.choice === 'now') {
      // Legacy signed links first validate scope and expiry; only navigate to
      // the public detail UI. Opening the existing dialog is not a report.
      window.location.replace(`/i/${data.incidenciaId}${whatsAppEnabled ? '?avisarAyuntamiento=1' : ''}`)
      return
    }
    preview.value={...data,photo:safePreviewPhoto(data.photo)}
  } catch { errorTemporal.value='No se ha podido cargar el aviso. Vuelve a intentarlo.' }
  finally { cargando.value=false }
}
async function confirmar() {
  if (!valido || !preview.value || enviando.value || resultado.value) return
  enviando.value = true; errorTemporal.value = ''
  try {
    const {status,data}=await notificationPost('/api/notificaciones/ayuntamiento/confirmar',{token:props.token})
    if ([400,410].includes(status)) return await mostrarResultado('Este enlace no es válido o ha caducado.')
    if (status !== 200 || data?.ok !== true || data.incidenciaId !== preview.value.incidenciaId || data.acknowledged !== true || typeof data.replayed !== 'boolean') throw Error('confirmation')
    await mostrarResultado('Gracias. Hemos registrado que ya has avisado.',data.incidenciaId)
  } catch { errorTemporal.value='No se ha podido confirmar ahora. Vuelve a intentarlo.' }
  finally { enviando.value=false }
}
onMounted(cargarPreview)
</script>
<style scoped>
.resultado-texto:focus { outline: none; }
.municipal-confirm-card { min-width: 0; overflow-wrap: anywhere; }
.municipal-confirm-card :deep(.v-btn) { min-width: 0; max-width: 100%; height: auto; min-height: var(--v-btn-height, 44px); padding-block: 10px; white-space: normal; }
.municipal-confirm-card :deep(.v-btn__content) { min-width: 0; max-width: 100%; white-space: normal; overflow-wrap: anywhere; text-align: center; }
</style>
